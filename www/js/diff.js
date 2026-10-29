/* Word-level diff (LCS) between a witness text and the representative text,
   with the desktop app's "minor difference" rules (abbreviations, acronyms, yod). */
(function (g) {
  const NIQQUD = /[֑-ׇ]/g;
  const PUNCT = /[.,;:!?()\[\]{}<>"'״׳\-–—־…*‎‏]/g;
  function norm(w) { return w.replace(NIQQUD, '').replace(PUNCT, ''); }
  function tokens(s) { return (s || '').split(/\s+/).filter(Boolean); }
  function isAbbrev(w) { return /["'״׳]/.test(w); }
  // a token that only marks an illegible stretch of a damaged fragment ("....", "?(???)")
  function isGap(w) { return !norm(w) && /[.?]/.test(w); }
  const letters = (w) => w.replace(NIQQUD, '').replace(/[^א-ת]/g, '');

  // Same word written differently: missing yod (not at the end), or cut short with a geresh (אמ' / אמר).
  function isMinor(src, ref) {
    const s = norm(src), r = norm(ref);
    if (!s || !r) return false;
    if (s === r) return true;
    // partly illegible in a fragment: each dot stands for a letter that can't be read (ו.. = ולא)
    if (src.includes('.')) {
      const pat = src.replace(NIQQUD, '').replace(/[^א-ת.]/g, '').replace(/\./g, '[א-ת]?');
      if (new RegExp('^' + pat + '$').test(r)) return true;
    }
    if ((s === 'אליעזר' || s === 'אלעזר') && (r === 'אליעזר' || r === 'אלעזר')) return false;
    if (s.replace(/י/g, '') === r.replace(/י/g, '') && !s.endsWith('י') && !r.endsWith('י')) return true;
    if (isAbbrev(src) && r.startsWith(s)) return true;
    if (isAbbrev(ref) && s.startsWith(r)) return true;
    return false;
  }

  // Is `acr` (with gershayim) an acronym of all of `words`? Each word gives one or more of its
  // letters in order (כנה"ג = כנסת הגדולה, בהכ"נ = בית הכנסת); a ו may be skipped.
  function acronymOf(acr, words) {
    if (!/["״]/.test(acr) || !words.length) return false;
    const L = letters(acr), F = words.map(letters);
    if (L.length < 2 || L.length < F.length) return false;
    const m = (li, wi, ci) => {
      if (li === L.length) return wi === F.length - 1 && ci > 0;
      if (wi >= F.length) return false;
      if (L[li] === 'ו' && m(li + 1, wi, ci)) return true;
      if (F[wi][ci] === L[li] && (m(li + 1, wi, ci + 1) || m(li + 1, wi + 1, 0))) return true;
      return ci > 0 && m(li, wi + 1, 0);
    };
    return m(0, 0, 0);
  }

  const MAX_ACR = 5;
  // Pairs up one changed stretch: A = representative words, B = witness words (both {w, i|j}).
  function alignBlock(A, B, out) {
    const hasGap = B.some((b) => isGap(b.w));
    let a = 0;
    for (let b = 0; b < B.length;) {
      const x = B[b];
      if (isGap(x.w)) { out.push({ t: 'gap', w: x.w, j: x.j }); b++; continue; }
      if (a >= A.length) { out.push({ t: 'add', w: x.w, j: x.j }); b++; continue; }
      const y = A[a];
      if (isMinor(x.w, y.w)) { out.push({ t: 'diff', w: x.w, was: y.w, j: x.j, i: y.i, minor: true }); a++; b++; continue; }
      let k = 0;
      for (let n = 2; n <= Math.min(MAX_ACR, A.length - a) && !k; n++) if (acronymOf(x.w, A.slice(a, a + n).map((z) => z.w))) k = n;
      if (k) {
        out.push({ t: 'diff', w: x.w, was: A.slice(a, a + k).map((z) => z.w).join(' '), j: x.j, i: y.i, minor: true });
        a += k; b++; continue;
      }
      for (let n = 2; n <= Math.min(MAX_ACR, B.length - b) && !k; n++) {
        const run = B.slice(b, b + n);
        if (!run.some((z) => isGap(z.w)) && acronymOf(y.w, run.map((z) => z.w))) k = n;
      }
      if (k) {
        for (let p = 0; p < k; p++) out.push({ t: 'diff', w: B[b + p].w, was: y.w, j: B[b + p].j, i: y.i, minor: true });
        a++; b += k; continue;
      }
      out.push({ t: 'diff', w: x.w, was: y.w, j: x.j, i: y.i, minor: false });
      a++; b++;
    }
    // representative words left over inside a stretch that has an illegible part are presumably in it
    if (!hasGap) for (; a < A.length; a++) out.push({ t: 'miss', w: A[a].w, i: A[a].i });
  }

  // Items in witness order: eq / diff / add / gap carry j (witness token index), miss carries i (representative index).
  function diffWords(repText, witText) {
    const a = tokens(repText), b = tokens(witText);
    const na = a.map(norm), nb = b.map(norm);
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = na[i] === nb[j] && na[i] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = [];
    let i = 0, j = 0, A = [], B = [];
    const flush = () => { if (A.length || B.length) alignBlock(A, B, out); A = []; B = []; };
    while (i < n || j < m) {
      if (i < n && j < m && na[i] === nb[j] && na[i]) { flush(); out.push({ t: 'eq', w: b[j], j, i }); i++; j++; }
      else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) { A.push({ w: a[i], i }); i++; }
      else { B.push({ w: b[j], j }); j++; }
    }
    flush();
    return out;
  }
  g.TalmudDiff = { diffWords, tokens, norm, isAbbrev, isMinor, isGap, acronymOf };
})(window);
