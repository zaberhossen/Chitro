//! Flood fill / magic wand for the Graphite sketch app.
//!
//! All passes are O(pixels): matching is one linear scan, the contiguous fill
//! is an iterative scanline (span) fill, dilations are separable Chebyshev
//! (square) distance passes, and the gap-closing regrowth is a bounded
//! multi-source BFS that only touches pixels it grows into.

use wasm_bindgen::prelude::*;

/// rgba: premultiplied RGBA8, rows top→bottom, width*height*4 bytes.
/// Returns a mask of width*height bytes: 255 = filled, 0 = not.
///
/// - `tolerance` 0..1: a pixel matches if max per-channel |p - seed| <= tolerance*255.
/// - `gap` (contiguous only): close gaps in line art up to ~2*gap px wide.
/// - `expand`: grow the final mask by N px into any pixel (walls included).
/// - `contiguous` false: select every matching pixel in the image.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn flood_fill(
    rgba: &[u8],
    width: u32,
    height: u32,
    x: u32,
    y: u32,
    tolerance: f32,
    gap: u32,
    expand: u32,
    contiguous: bool,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let n = w * h;
    let mut mask = vec![0u8; n];
    if n == 0 || rgba.len() < n * 4 || x >= width || y >= height {
        return mask;
    }
    let (sx, sy) = (x as usize, y as usize);
    let matches = match_map(rgba, n, sy * w + sx, tolerance);

    if !contiguous {
        for (m, &k) in mask.iter_mut().zip(matches.iter()) {
            *m = k.wrapping_neg(); // 1 -> 255, 0 -> 0
        }
    } else if gap == 0 {
        span_fill(&matches, w, h, sx, sy, &mut mask);
    } else {
        gap_fill(&matches, w, h, sx, sy, gap as usize, &mut mask);
    }

    if expand > 0 {
        let grown = dilate(&mask, w, h, expand as usize);
        for (m, g) in mask.iter_mut().zip(grown) {
            *m = g.wrapping_neg();
        }
    }
    mask
}

/// 1 where the pixel matches the seed colour within tolerance, else 0.
fn match_map(rgba: &[u8], n: usize, seed: usize, tolerance: f32) -> Vec<u8> {
    let tol = if tolerance.is_nan() { 0.0 } else { tolerance.clamp(0.0, 1.0) };
    // Small epsilon so e.g. 0.2*255 = 51.000001 still means "<= 51".
    let thr = (tol * 255.0 + 1e-3).floor() as u8;
    let s = &rgba[seed * 4..seed * 4 + 4];
    let (s0, s1, s2, s3) = (s[0], s[1], s[2], s[3]);
    let mut out = vec![0u8; n];
    if thr == 0 {
        let sv = u32::from_ne_bytes([s0, s1, s2, s3]);
        for (o, p) in out.iter_mut().zip(rgba.chunks_exact(4)) {
            *o = (u32::from_ne_bytes([p[0], p[1], p[2], p[3]]) == sv) as u8;
        }
    } else {
        for (o, p) in out.iter_mut().zip(rgba.chunks_exact(4)) {
            let d = p[0]
                .abs_diff(s0)
                .max(p[1].abs_diff(s1))
                .max(p[2].abs_diff(s2))
                .max(p[3].abs_diff(s3));
            *o = (d <= thr) as u8;
        }
    }
    out
}

/// 4-connected iterative scanline fill over `pass` (non-zero = passable).
/// Writes 255 into `mask`; already-filled pixels act as visited markers.
fn span_fill(pass: &[u8], w: usize, h: usize, sx: usize, sy: usize, mask: &mut [u8]) {
    let mut stack: Vec<(u32, u32)> = Vec::with_capacity(1024);
    stack.push((sx as u32, sy as u32));
    let open = |m: &[u8], i: usize| pass[i] != 0 && m[i] == 0;

    while let Some((x, y)) = stack.pop() {
        let (x, y) = (x as usize, y as usize);
        let row = y * w;
        if !open(mask, row + x) {
            continue;
        }
        let mut l = x;
        while l > 0 && open(mask, row + l - 1) {
            l -= 1;
        }
        let mut r = x;
        while r + 1 < w && open(mask, row + r + 1) {
            r += 1;
        }
        mask[row + l..=row + r].fill(255);

        let scan = |ny: usize, stack: &mut Vec<(u32, u32)>, mask: &[u8]| {
            let nrow = ny * w;
            let mut i = l;
            while i <= r {
                if open(mask, nrow + i) {
                    stack.push((i as u32, ny as u32));
                    while i <= r && open(mask, nrow + i) {
                        i += 1;
                    }
                } else {
                    i += 1;
                }
            }
        };
        if y > 0 {
            scan(y - 1, &mut stack, mask);
        }
        if y + 1 < h {
            scan(y + 1, &mut stack, mask);
        }
    }
}

/// Gap-closing fill: flood through pixels that are not within `g` of a wall,
/// then regrow `g` px back toward the walls through matching pixels only.
fn gap_fill(matches: &[u8], w: usize, h: usize, sx: usize, sy: usize, g: usize, mask: &mut [u8]) {
    let walls: Vec<u8> = matches.iter().map(|&m| m ^ 1).collect();
    let mut pass = dilate(&walls, w, h, g);
    drop(walls);
    for (p, &m) in pass.iter_mut().zip(matches.iter()) {
        *p = (*p == 0 && m != 0) as u8;
    }
    if pass[sy * w + sx] == 0 {
        // Seed sits inside the dilated wall band: fall back to a plain fill.
        drop(pass);
        span_fill(matches, w, h, sx, sy, mask);
        return;
    }
    span_fill(&pass, w, h, sx, sy, mask);
    drop(pass);
    grow_constrained(matches, w, h, g, mask);
}

/// Grow `mask` by up to `g` steps (8-connected, Chebyshev metric) into matching
/// pixels only. Diagonal steps require one of the two orthogonal neighbours to
/// match, so the growth cannot slip between corner-touching wall pixels.
fn grow_constrained(matches: &[u8], w: usize, h: usize, g: usize, mask: &mut [u8]) {
    let can_enter = |mask: &[u8], i: usize| matches[i] != 0 && mask[i] == 0;
    // Initial frontier: filled pixels with an enterable pixel in their 3×3
    // neighbourhood. Per row, first OR the enterable flags of rows y-1..=y+1
    // into `vrow` (sequential, branch-free), then test a 3-wide window.
    let mut frontier: Vec<u32> = Vec::new();
    let mut vrow = vec![0u8; w];
    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        vrow.fill(0);
        for ny in y0..=y1 {
            let r = ny * w;
            for ((v, &m), &k) in vrow.iter_mut().zip(&matches[r..r + w]).zip(&mask[r..r + w]) {
                *v |= m & (k == 0) as u8;
            }
        }
        let row = y * w;
        for x in 0..w {
            if mask[row + x] != 0 {
                let l = x.saturating_sub(1);
                let r = (x + 1).min(w - 1);
                if (vrow[l] | vrow[x] | vrow[r]) != 0 {
                    frontier.push((row + x) as u32);
                }
            }
        }
    }

    let mut next: Vec<u32> = Vec::new();
    for _ in 0..g {
        if frontier.is_empty() {
            break;
        }
        for &p in &frontier {
            let p = p as usize;
            let (x, y) = (p % w, p / w);
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx = x as i64 + dx as i64;
                    let ny = y as i64 + dy as i64;
                    if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                        continue;
                    }
                    let (nx, ny) = (nx as usize, ny as usize);
                    let q = ny * w + nx;
                    if !can_enter(mask, q) {
                        continue;
                    }
                    if dx != 0 && dy != 0 && matches[y * w + nx] == 0 && matches[ny * w + x] == 0 {
                        continue;
                    }
                    mask[q] = 255;
                    next.push(q as u32);
                }
            }
        }
        std::mem::swap(&mut frontier, &mut next);
        next.clear();
    }
}

/// Chebyshev (square) dilation of `src` (non-zero = set) by radius `r`.
/// Returns 1/0. Separable: horizontal then vertical, each O(pixels) via
/// forward/backward distance-to-nearest-set passes.
fn dilate(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let n = w * h;
    let mut horiz = vec![0u8; n];
    // Horizontal pass, row by row.
    for y in 0..h {
        let row = y * w;
        let s = &src[row..row + w];
        let o = &mut horiz[row..row + w];
        let mut d = usize::MAX / 2;
        for x in 0..w {
            d = if s[x] != 0 { 0 } else { d.saturating_add(1) };
            o[x] = (d <= r) as u8;
        }
        d = usize::MAX / 2;
        for x in (0..w).rev() {
            d = if s[x] != 0 { 0 } else { d.saturating_add(1) };
            o[x] |= (d <= r) as u8;
        }
    }
    // Vertical pass, processed row-wise with a per-column distance array so
    // memory access stays sequential.
    let mut out = vec![0u8; n];
    let mut dist = vec![u32::MAX / 2; w];
    let r32 = r.min(u32::MAX as usize / 4) as u32;
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let d = if horiz[row + x] != 0 { 0 } else { dist[x].saturating_add(1) };
            dist[x] = d;
            out[row + x] = (d <= r32) as u8;
        }
    }
    dist.fill(u32::MAX / 2);
    for y in (0..h).rev() {
        let row = y * w;
        for x in 0..w {
            let d = if horiz[row + x] != 0 { 0 } else { dist[x].saturating_add(1) };
            dist[x] = d;
            out[row + x] |= (d <= r32) as u8;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [u8; 4] = [255, 255, 255, 255];
    const BLACK: [u8; 4] = [0, 0, 0, 255];

    struct Img {
        w: u32,
        h: u32,
        px: Vec<u8>,
    }

    impl Img {
        fn new(w: u32, h: u32, c: [u8; 4]) -> Self {
            let mut px = Vec::with_capacity((w * h * 4) as usize);
            for _ in 0..w * h {
                px.extend_from_slice(&c);
            }
            Img { w, h, px }
        }
        fn set(&mut self, x: u32, y: u32, c: [u8; 4]) {
            let i = ((y * self.w + x) * 4) as usize;
            self.px[i..i + 4].copy_from_slice(&c);
        }
        /// 1-px outline of the rectangle [x0,x1]×[y0,y1].
        fn outline(&mut self, x0: u32, y0: u32, x1: u32, y1: u32, c: [u8; 4]) {
            for x in x0..=x1 {
                self.set(x, y0, c);
                self.set(x, y1, c);
            }
            for y in y0..=y1 {
                self.set(x0, y, c);
                self.set(x1, y, c);
            }
        }
        fn fill(&self, x: u32, y: u32, tol: f32, gap: u32, expand: u32, contiguous: bool) -> Vec<u8> {
            flood_fill(&self.px, self.w, self.h, x, y, tol, gap, expand, contiguous)
        }
    }

    fn at(m: &[u8], w: u32, x: u32, y: u32) -> u8 {
        m[(y * w + x) as usize]
    }
    fn count(m: &[u8]) -> usize {
        m.iter().filter(|&&v| v != 0).count()
    }

    #[test]
    fn closed_outline_stays_inside() {
        let mut img = Img::new(40, 40, WHITE);
        img.outline(10, 10, 29, 29, BLACK);
        let m = img.fill(20, 20, 0.0, 0, 0, true);
        assert_eq!(count(&m), 18 * 18);
        assert_eq!(at(&m, 40, 11, 11), 255);
        assert_eq!(at(&m, 40, 10, 10), 0);
        assert_eq!(at(&m, 40, 5, 5), 0);
        assert!(m.iter().all(|&v| v == 0 || v == 255));
    }

    fn gapped() -> Img {
        let mut img = Img::new(60, 60, WHITE);
        img.outline(15, 15, 44, 44, BLACK);
        // 2-px gap in the top edge.
        img.set(30, 15, WHITE);
        img.set(31, 15, WHITE);
        img
    }

    #[test]
    fn two_px_gap_leaks_without_gap_closing() {
        let img = gapped();
        let m = img.fill(30, 30, 0.0, 0, 0, true);
        assert_eq!(at(&m, 60, 2, 2), 255, "should leak outside");
    }

    #[test]
    fn two_px_gap_closed_with_gap_3() {
        let img = gapped();
        let m = img.fill(30, 30, 0.0, 3, 0, true);
        assert_eq!(at(&m, 60, 2, 2), 0, "must not leak");
        assert_eq!(at(&m, 60, 30, 5), 0, "must not leak above the gap");
        // Regrowth reaches right up to the walls.
        assert_eq!(at(&m, 60, 16, 16), 255);
        assert_eq!(at(&m, 60, 43, 43), 255);
        assert_eq!(at(&m, 60, 16, 30), 255);
        // Never paints over walls.
        assert_eq!(at(&m, 60, 15, 30), 0);
        // Interior fully filled except possibly the gap mouth itself.
        let inside = 28 * 28;
        let filled = count(&m);
        assert!(filled <= inside && filled >= inside - 4, "filled={filled}");
        // Nothing filled outside the interior box.
        for y in 0..60 {
            for x in 0..60 {
                if !(16..=43).contains(&x) || !(16..=43).contains(&y) {
                    assert_eq!(at(&m, 60, x, y), 0, "leak at {x},{y}");
                }
            }
        }
    }

    #[test]
    fn gap_seed_in_wall_band_falls_back_to_plain_fill() {
        let mut img = Img::new(20, 20, WHITE);
        img.outline(5, 5, 14, 14, BLACK);
        // Seed right next to the wall; the dilated band covers it.
        let m = img.fill(6, 6, 0.0, 3, 0, true);
        assert_eq!(count(&m), 8 * 8);
    }

    #[test]
    fn tolerance_behaviour() {
        let mut img = Img::new(10, 1, [100, 100, 100, 255]);
        img.set(3, 0, [120, 100, 100, 255]); // diff 20
        img.set(6, 0, [100, 100, 160, 255]); // diff 60
        let exact = img.fill(0, 0, 0.0, 0, 0, true);
        assert_eq!(count(&exact), 3);
        // 20/255 ≈ 0.0784: 0.08 lets the diff-20 pixel through, but not diff-60.
        let mid = img.fill(0, 0, 0.08, 0, 0, true);
        assert_eq!(count(&mid), 6);
        let edge = img.fill(0, 0, 20.0 / 255.0, 0, 0, true);
        assert_eq!(count(&edge), 6, "diff == tolerance*255 matches");
        let below = img.fill(0, 0, 19.0 / 255.0, 0, 0, true);
        assert_eq!(count(&below), 3);
        let all = img.fill(0, 0, 1.0, 0, 0, true);
        assert_eq!(count(&all), 10);
        // Alpha counts as a channel.
        let mut a = Img::new(4, 1, [0, 0, 0, 0]);
        a.set(2, 0, [0, 0, 0, 10]);
        assert_eq!(count(&a.fill(0, 0, 0.0, 0, 0, true)), 2);
    }

    #[test]
    fn non_contiguous_selects_all_matches() {
        let mut img = Img::new(40, 40, WHITE);
        img.outline(10, 10, 29, 29, BLACK);
        let m = img.fill(20, 20, 0.0, 0, 0, false);
        assert_eq!(count(&m), 40 * 40 - (4 * 19));
        assert_eq!(at(&m, 40, 2, 2), 255);
        assert_eq!(at(&m, 40, 10, 10), 0);
        let walls = img.fill(10, 10, 0.0, 5, 0, false);
        assert_eq!(count(&walls), 4 * 19, "gap ignored in global mode");
    }

    #[test]
    fn seed_out_of_bounds_is_empty() {
        let img = Img::new(8, 8, WHITE);
        assert_eq!(count(&img.fill(8, 0, 0.0, 0, 0, true)), 0);
        assert_eq!(count(&img.fill(0, 100, 0.0, 0, 0, true)), 0);
        assert_eq!(img.fill(8, 0, 0.0, 0, 0, true).len(), 64);
        // Short buffer is also rejected safely.
        assert_eq!(count(&flood_fill(&[0u8; 10], 8, 8, 0, 0, 0.0, 0, 0, true)), 0);
    }

    #[test]
    fn expand_grows_by_n() {
        let mut img = Img::new(40, 40, WHITE);
        // Solid 10×10 black block at [15,24]².
        for y in 15..25 {
            for x in 15..25 {
                img.set(x, y, BLACK);
            }
        }
        let m = img.fill(20, 20, 0.0, 0, 3, true);
        assert_eq!(count(&m), 16 * 16);
        assert_eq!(at(&m, 40, 12, 12), 255);
        assert_eq!(at(&m, 40, 11, 12), 0);
        assert_eq!(at(&m, 40, 27, 27), 255);
        assert_eq!(at(&m, 40, 28, 27), 0);
        // Expanding into walls: interior fill grows over the 1-px outline.
        let mut o = Img::new(40, 40, WHITE);
        o.outline(10, 10, 29, 29, BLACK);
        let m = o.fill(20, 20, 0.0, 0, 1, true);
        assert_eq!(count(&m), 20 * 20);
        assert_eq!(at(&m, 40, 10, 10), 255);
    }

    #[test]
    fn big_blank_fill_completes() {
        let n = 4096u32;
        let img = Img::new(n, n, WHITE);
        let m = img.fill(n / 2, n / 2, 0.0, 0, 0, true);
        assert_eq!(count(&m), (n * n) as usize);
        let m = img.fill(0, 0, 0.0, 2, 0, true);
        assert_eq!(count(&m), (n * n) as usize);
    }

    #[test]
    fn serpentine_maze_no_stack_overflow() {
        // Long snake corridor stresses the span stack.
        let (w, h) = (501u32, 501u32);
        let mut img = Img::new(w, h, WHITE);
        for y in (1..h).step_by(2) {
            for x in 0..w {
                img.set(x, y, BLACK);
            }
            let hole = if (y / 2) % 2 == 0 { w - 1 } else { 0 };
            img.set(hole, y, WHITE);
        }
        let m = img.fill(0, 0, 0.0, 0, 0, true);
        let whites = img.px.chunks_exact(4).filter(|p| *p == WHITE).count();
        assert_eq!(count(&m), whites);
    }
}
