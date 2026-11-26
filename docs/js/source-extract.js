/* Turns an arbitrary uploaded source .pptx into a structured content model:
   title slide, "Au programme" categories, and a list of content slides each
   broken into title + intro + heading/body items (or table rows, when a
   slide's shapes form a clean grid). Generic — no gabarit knowledge here. */
(function (global) {
  "use strict";

  const { NS, tag, firstTag } = window.PG_OOXML;

  const STOPWORDS = new Set(
    (
      "le la les un une des de du au aux et ou en dans sur pour par avec sans " +
      "ce cet cette ces son sa ses leur leurs votre vos notre nos vous nous " +
      "est sont être avoir a ont qui que quoi dont où comme plus moins bien " +
      "tout tous toute toutes pas ne se ça il elle on y d l qu s c j"
    ).split(" ")
  );

  function tokenize(text) {
    return (text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  }

  /* Truncates at the last word boundary at or before maxLen (never mid-word).
     If the text has no space before maxLen, returns it whole rather than
     chopping a single long word. */
  function truncateAtWord(text, maxLen) {
    const t = (text || "").trim();
    if (t.length <= maxLen) return t;
    const cut = t.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(" ");
    const safe = lastSpace > 0 ? cut.slice(0, lastSpace) : cut;
    return safe.trim() + "…";
  }

  /* Locates the shape's own <a:xfrm> — scoped to its <p:spPr> (sp/pic) or
     its direct <p:xfrm> (graphicFrame) — rather than a deep subtree search.
     A deep search via getElementsByTagNameNS can match an unrelated <a:ext>
     sitting inside <p:cNvPr><a:extLst> metadata (e.g. PowerPoint's
     a16:creationId tracking element), which appears earlier in document
     order than the real geometry and yields NaN position/size. */
  function readXfrm(child, local) {
    let xfrm = null;
    if (local === "sp" || local === "pic") {
      const spPr = firstTag(child, NS.p, "spPr");
      if (spPr) xfrm = firstTag(spPr, NS.a, "xfrm");
    } else if (local === "graphicFrame") {
      xfrm = firstTag(child, NS.p, "xfrm");
    }
    return xfrm;
  }

  function readShapes(slideDoc) {
    const spTree = firstTag(slideDoc, NS.p, "spTree");
    const shapes = [];
    for (const child of Array.from(spTree.children)) {
      const local = child.localName;
      if (local !== "sp" && local !== "pic" && local !== "graphicFrame") continue;
      const xfrm = readXfrm(child, local);
      const off = xfrm ? firstTag(xfrm, NS.a, "off") : null;
      const ext = xfrm ? firstTag(xfrm, NS.a, "ext") : null;
      const pos = off
        ? {
            x: parseInt(off.getAttribute("x"), 10),
            y: parseInt(off.getAttribute("y"), 10),
            cx: ext ? parseInt(ext.getAttribute("cx"), 10) : 0,
            cy: ext ? parseInt(ext.getAttribute("cy"), 10) : 0,
          }
        : null;

      let text = "";
      let bold = false;
      let maxSize = 0;
      let blipRid = null;
      if (local === "pic") {
        const blip = firstTag(child, NS.a, "blip");
        if (blip) blipRid = blip.getAttributeNS(NS.r, "embed");
      }
      if (local === "sp") {
        const txBody = firstTag(child, NS.p, "txBody");
        if (txBody) {
          const paraTexts = [];
          for (const p of tag(txBody, NS.a, "p")) {
            let pText = "";
            for (const r of tag(p, NS.a, "r")) {
              const t = firstTag(r, NS.a, "t");
              if (t) pText += t.textContent;
              const rPr = firstTag(r, NS.a, "rPr");
              if (rPr) {
                if (rPr.getAttribute("b") === "1") bold = true;
                const sz = rPr.getAttribute("sz");
                if (sz) maxSize = Math.max(maxSize, parseInt(sz, 10));
              }
            }
            paraTexts.push(pText);
          }
          text = paraTexts.join("\n").trim();
        }
      }

      shapes.push({ kind: local, text, bold, maxSize, pos, blipRid });
    }
    return shapes;
  }

  function isNumericLabel(text) {
    return /^\d{1,2}$/.test(text.trim());
  }

  /* Reading order by position (row-major: top-to-bottom, then left-to-right
     within a row band) — more reliable than raw XML shape order, which some
     generators (e.g. diagonal step diagrams) don't emit in visual order. */
  function sortByPosition(shapes) {
    const YB = 50000; // ~0.05in tolerance for "same row"
    return shapes.slice().sort((a, b) => {
      const ay = a.pos ? a.pos.y : 0;
      const by = b.pos ? b.pos.y : 0;
      if (Math.abs(ay - by) > YB) return ay - by;
      const ax = a.pos ? a.pos.x : 0;
      const bx = b.pos ? b.pos.x : 0;
      return ax - bx;
    });
  }

  /* Split a shape list into {heading, body} items. Headings (short/bold
     shapes) are ordered top-to-bottom/left-to-right; each then geometrically
     claims the nearest unclaimed non-heading shape roughly below it at a
     similar x (its "body") — this matches multi-column card grids (heading
     directly above its own body, shared row-y across columns) without
     depending on the source's raw XML shape order, which some generators
     (e.g. diagonal step diagrams) don't emit in visual/logical order. */
  function pairItems(rawShapes) {
    const shapes = rawShapes.filter((s) => s.text && !isNumericLabel(s.text));
    const headings = [];
    const bodies = [];
    for (const s of shapes) {
      const looksLikeHeading = s.text.length <= 90 && (s.bold || s.maxSize >= 1500);
      (looksLikeHeading ? headings : bodies).push(s);
    }

    if (headings.length === 0) {
      return shapes.map((s) => ({ heading: "", body: s.text }));
    }

    const orderedHeadings = sortByPosition(headings);
    const claimed = new Set();
    const X_TOLERANCE = 500000; // ~0.55in: same "column" as its heading

    const items = orderedHeadings.map((h) => {
      let best = null;
      let bestDist = Infinity;
      for (const b of bodies) {
        if (claimed.has(b) || !b.pos || !h.pos) continue;
        const dx = Math.abs(b.pos.x - h.pos.x);
        if (dx > X_TOLERANCE) continue;
        const dy = b.pos.y - h.pos.y;
        const dist = dy >= 0 ? dy : Math.abs(dy) + 1e7; // strongly prefer bodies below their heading
        if (dist < bestDist) {
          bestDist = dist;
          best = b;
        }
      }
      if (best) claimed.add(best);
      return { heading: h.text, body: best ? best.text : "" };
    });

    for (const b of bodies) {
      if (!claimed.has(b)) items.push({ heading: "", body: b.text });
    }
    return items;
  }

  /* Detect a grid of short text shapes (used for slides that fake a table
     with individually positioned cells, e.g. pptxgenjs-built comparisons). */
  function detectTable(shapes) {
    const cells = shapes.filter((s) => s.kind === "sp" && s.text && s.pos);
    if (cells.length < 9) return null;

    const bucket = (v) => Math.round(v / 150000);
    const xVals = [...new Set(cells.map((c) => bucket(c.pos.x)))].sort((a, b) => a - b);
    const yVals = [...new Set(cells.map((c) => bucket(c.pos.y)))].sort((a, b) => a - b);
    const xBuckets = new Map(xVals.map((v, i) => [v, i]));
    const yBuckets = new Map(yVals.map((v, i) => [v, i]));
    const nCols = xBuckets.size;
    const nRows = yBuckets.size;
    if (nCols < 3 || nRows < 3) return null;
    if (cells.length < nCols * nRows * 0.7) return null;

    const grid = Array.from({ length: nRows }, () => new Array(nCols).fill(""));
    for (const c of cells) {
      const r = yBuckets.get(bucket(c.pos.y));
      const col = xBuckets.get(bucket(c.pos.x));
      grid[r][col] = c.text;
    }
    return { headerRow: grid[0], rows: grid.slice(1) };
  }

  function extractSlideContent(shapes) {
    const textShapes = shapes.filter((s) => s.text);
    if (textShapes.length === 0) return null;

    const title = textShapes[0].text;
    let rest = textShapes.slice(1);

    let intro = "";
    let introShape = null;
    if (rest.length && rest[0].text.length >= 70 && rest[0].pos && rest[0].pos.cx > 3000000) {
      introShape = rest[0];
      intro = introShape.text;
      rest = rest.slice(1);
    }

    const excluded = new Set([textShapes[0], introShape].filter(Boolean));
    const table = detectTable(shapes.filter((s) => !excluded.has(s)));
    const items = table ? [] : pairItems(rest);

    // 1.2M EMU (~1.3in) floor excludes small per-item icon glyphs (~0.3in)
    // that sit inline with a heading rather than serving as the slide's
    // illustration.
    const ILLUSTRATION_MIN = 1200000;
    const pics = shapes.filter(
      (s) => s.kind === "pic" && s.blipRid && s.pos && s.pos.cx >= ILLUSTRATION_MIN && s.pos.cy >= ILLUSTRATION_MIN
    );
    let imageRid = null;
    if (pics.length) {
      pics.sort((a, b) => b.pos.cx * b.pos.cy - a.pos.cx * a.pos.cy);
      // A "cards with a background picture per item" layout (e.g. 4 cards,
      // each backed by the same or a same-size decorative PNG reused as a
      // tinted panel) produces several large pics above ILLUSTRATION_MIN
      // that are NOT a genuine single hero illustration. Confirmed on a
      // real deck: 3 of 4 "pictures" on one slide were literally the same
      // rId reused as each card's backdrop. Only pick an image when either
      // a single rId repeats (unambiguous decorative reuse — never a real
      // illustration) is absent, and the top candidate clearly dominates
      // the runner-up in area (a real hero photo isn't matched in size by
      // a second large picture on the same slide).
      const ridCounts = new Map();
      for (const p of pics) ridCounts.set(p.blipRid, (ridCounts.get(p.blipRid) || 0) + 1);
      const hasRepeatedRid = [...ridCounts.values()].some((n) => n > 1);
      const top = pics[0];
      const runnerUp = pics[1];
      const topArea = top.pos.cx * top.pos.cy;
      const runnerUpArea = runnerUp ? runnerUp.pos.cx * runnerUp.pos.cy : 0;
      const topDominates = !runnerUp || runnerUpArea < topArea * 0.6;
      if (!hasRepeatedRid && topDominates) imageRid = top.blipRid;
    }

    return { title, intro, items, table, imageRid };
  }

  function resolveRelTarget(baseDir, target) {
    if (target.startsWith("/")) return target.slice(1);
    const parts = baseDir.split("/").concat(target.split("/"));
    const out = [];
    for (const part of parts) {
      if (part === "" || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return out.join("/");
  }

  /* Resolve a slide-local blip rId to raw image bytes + extension via that
     slide's own .rels file (rels Targets are relative to ppt/slides/, the
     directory of the slide part itself — not its _rels subfolder). Also
     returns the resolved media part path — the same physical image can be
     referenced by a different rId on every slide it appears on (e.g. a
     reused decorative asset), so callers that want to dedup across a whole
     deck need something more stable than the per-slide rId. */
  async function resolveSlideImage(pkg, slideNum, rid) {
    if (!rid) return null;
    const relsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    if (!pkg.has(relsPath)) return null;
    const relsDoc = await pkg.readXml(relsPath);
    const rel = tag(relsDoc, NS.rel, "Relationship").find((r) => r.getAttribute("Id") === rid);
    if (!rel) return null;
    const mediaPath = resolveRelTarget("ppt/slides", rel.getAttribute("Target"));
    if (!pkg.has(mediaPath)) return null;
    const bytes = await pkg.bytes(mediaPath);
    const ext = mediaPath.split(".").pop().toLowerCase();
    return { bytes, ext, mediaPath };
  }

  // Raster formats a browser can actually decode in an <img> tag. PowerPoint
  // decks commonly embed EMF/WMF (Windows vector metafiles — icons, simple
  // diagrams, pasted clip art) as regular <p:pic> shapes above the size
  // floor below; a browser can't render those at all, so they'd land in the
  // library as a blank/black tile — confirmed in production: several such
  // "empty cartouche"-looking entries after extracting from a real deck,
  // exactly the kind of empty box the library is meant never to collect.
  const RENDERABLE_IMAGE_EXT = new Set(["png", "jpg", "jpeg", "jpe", "jfif", "gif", "webp", "bmp", "svg"]);

  /* Standalone "just pull the pictures out" pass, independent of
     extractSourceModel()'s title/programme/content-slide structure — a
     dedicated "extract the illustrations from this PPTX" tab has no reason
     to require the 3-slide-minimum, first-slide-is-a-title-page shape that
     mode expects, since the source deck may not follow that convention at
     all. Every picture above the same size floor extractSlideContent() uses
     (skips small per-item icons/logos), in a browser-renderable format, is
     added to the persistent library, one entry per distinct underlying
     image — a decorative asset reused across many slides (same media part,
     different per-slide rId) is only added once. Returns
     { total, added, skipped } — added/skipped mirror addIllustration()'s own
     label+size dedup against what was already in the library before this
     run (pictures skipped for being an unsupported format aren't counted in
     either — they were never real candidates). */
  async function extractAllIllustrations(pkg) {
    const slideNums = pkg
      .listFiles()
      .map((f) => f.match(/^ppt\/slides\/slide(\d+)\.xml$/))
      .filter(Boolean)
      .map((m) => parseInt(m[1], 10))
      .sort((a, b) => a - b);

    const ILLUSTRATION_MIN = 1200000; // same floor as extractSlideContent()
    const seenMediaPaths = new Set();
    let total = 0;
    let added = 0;

    for (const num of slideNums) {
      const doc = await pkg.readXml(`ppt/slides/slide${num}.xml`);
      const shapes = readShapes(doc);
      const titleShape = shapes.find((s) => s.text);
      const slideLabel = titleShape ? titleShape.text : `Illustration diapositive ${num}`;
      const slideText = shapes
        .filter((s) => s.text)
        .map((s) => s.text)
        .join(" ");
      const pics = shapes.filter(
        (s) => s.kind === "pic" && s.blipRid && s.pos && s.pos.cx >= ILLUSTRATION_MIN && s.pos.cy >= ILLUSTRATION_MIN
      );
      for (const pic of pics) {
        const image = await resolveSlideImage(pkg, num, pic.blipRid);
        if (!image || seenMediaPaths.has(image.mediaPath)) continue;
        seenMediaPaths.add(image.mediaPath);
        if (!RENDERABLE_IMAGE_EXT.has(image.ext.toLowerCase())) continue;
        total++;
        if (!window.PG_ILLUSTRATIONS) continue;
        const before = (await window.PG_ILLUSTRATIONS.getAllIllustrations()).length;
        await window.PG_ILLUSTRATIONS.addIllustration({
          label: slideLabel,
          text: slideText,
          bytes: image.bytes,
          ext: image.ext,
        });
        const after = (await window.PG_ILLUSTRATIONS.getAllIllustrations()).length;
        if (after > before) added++;
      }
    }

    return { total, added, skipped: total - added };
  }

  // Literal, unmodified heading text on the gabarit's own fixed/boilerplate
  // slides (Département intro, sommaire placeholder, "pour aller plus
  // loin", "fin de séance") — recognized by exact match regardless of
  // slide position, so re-reading a deck this tool itself generated can
  // reliably skip its own chrome and keep only the actually generated
  // content.
  const GABARIT_FIXED_TITLES = new Set([
    "Le Département en quelques mots...",
    "Le Département et le numérique",
    "Une équipe de conseillers numériques à votre service",
    "Sommaire",
    "Pour aller plus loin...",
    "Fin de la séance",
  ]);

  /* Reads back a deck this tool generated, for the "Créer depuis un thème"
     revision flow (see scratch-build.js's reviseScratchDeck()) — lets a
     user hand back an already-downloaded .pptx to start giving
     modification instructions on it, instead of only being able to revise
     whatever was generated earlier in the same browser session.

     Unlike extractSourceModel(), which assumes an arbitrary source deck's
     first two slides are a title page and a programme/sommaire page, this
     recognizes the gabarit's own fixed boilerplate slides by their literal
     heading text (GABARIT_FIXED_TITLES) and skips them wherever they fall,
     keeping every other slide as content.

     Deliberate simplification, flagged rather than silently assumed:
     section/divider boundaries and the dedicated "closing" slide aren't
     reconstructed — every remaining slide becomes one flat contentSlides
     list under a single programme entry. The revision API call re-derives
     its own section structure from the instruction anyway, so round-
     tripping the original section boundaries isn't needed for this to
     work. */
  async function extractGeneratedDeckModel(pkg) {
    const slideNums = pkg
      .listFiles()
      .map((f) => f.match(/^ppt\/slides\/slide(\d+)\.xml$/))
      .filter(Boolean)
      .map((m) => parseInt(m[1], 10))
      .sort((a, b) => a - b);

    if (!slideNums.length) throw new Error("Aucune diapositive trouvée dans ce fichier.");

    const first = readShapes(await pkg.readXml(`ppt/slides/slide${slideNums[0]}.xml`)).filter((s) => s.text);
    const title = { main: first[0] ? first[0].text : "", intro: first[1] ? first[1].text : "", tags: [] };

    const contentSlides = [];
    for (const num of slideNums.slice(1)) {
      const shapes = readShapes(await pkg.readXml(`ppt/slides/slide${num}.xml`)).filter((s) => s.text);
      if (!shapes.length) continue;
      const slideTitle = shapes[0].text.trim();
      if (GABARIT_FIXED_TITLES.has(slideTitle)) continue;
      const items = pairItems(shapes.slice(1));
      if (!items.length) continue; // divider (title only) or genuinely empty
      contentSlides.push({ title: slideTitle, intro: "", items, image: null, table: null });
    }

    if (!contentSlides.length) {
      throw new Error("Aucun contenu reconnu dans ce fichier — a-t-il bien été généré par cet outil ?");
    }

    return {
      title,
      programme: [{ heading: title.main, body: "" }],
      contentSlides,
      closing: null,
    };
  }

  const CLOSING_KEYWORDS = ["recapitulat", "conclusion", "resume", "bilan"];

  function looksLikeClosing(title) {
    const norm = title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");
    return CLOSING_KEYWORDS.some((k) => norm.includes(k));
  }

  /* The gabarit's own final slide always carries the département's fixed
     contact block (phone/email/site) — confirmed in production: a source
     deck's own "Besoin d'aide ?" slide made up of just that same
     phone/email/site duplicated it verbatim in a merged output. Detected
     by the specific contact details rather than the generic "besoin
     d'aide" phrasing, since a slide with a *different* helpline (e.g.
     FranceConnect's own, seen in a real source) is legitimate content,
     not a duplicate. Requiring at least 2 of the 3 avoids a false hit on
     a substantial troubleshooting slide that merely lists the
     conseiller numérique email as one line among others — confirmed in
     production: an earlier version matching on just 1 signature dropped a
     whole "mes identifiants ne fonctionnent pas" slide over that. */
  const DEPT_CONTACT_SIGNATURES = [
    "lotetgaronne.fr/inclusion-numerique",
    "conseiller-numerique@lotetgaronne.fr",
    "05 53 47 31 32",
  ];

  function looksLikeDeptContactDuplicate(text) {
    const norm = text.toLowerCase();
    const hits = DEPT_CONTACT_SIGNATURES.filter((sig) => norm.includes(sig)).length;
    return hits >= 2;
  }

  /* pkg: PptxPackage of the uploaded source deck. Returns:
     { title: {main, intro, tags}, programme: [{heading,body}],
       contentSlides: [{num,title,intro,items,table}], closing: {...}|null } */
  async function extractSourceModel(pkg) {
    const slideNums = pkg
      .listFiles()
      .map((f) => f.match(/^ppt\/slides\/slide(\d+)\.xml$/))
      .filter(Boolean)
      .map((m) => parseInt(m[1], 10))
      .sort((a, b) => a - b);

    if (slideNums.length < 3) {
      throw new Error("Le fichier source doit contenir au moins 3 diapositives.");
    }

    const docs = {};
    for (const n of slideNums) docs[n] = await pkg.readXml(`ppt/slides/slide${n}.xml`);

    const titleShapes = readShapes(docs[slideNums[0]]);
    const titleText = titleShapes.filter((s) => s.text);
    const title = {
      main: titleText[0] ? titleText[0].text : "",
      intro: titleText[1] ? titleText[1].text : "",
      tags: titleText.slice(2).map((s) => s.text),
    };

    const programmeShapes = readShapes(docs[slideNums[1]]);
    const programmeItems = pairItems(
      programmeShapes.filter((s) => s.text && !isNumericLabel(s.text)).slice(2)
    );
    const programme = programmeItems.map((it) => ({
      heading: it.heading || truncateAtWord(it.body, 60),
      body: it.body,
    }));

    const contentNums = slideNums.slice(2);
    const contentSlides = [];
    let closing = null;
    // Title-only slides (section dividers) carry no content: keeping them
    // produced an empty slide with a red "contenu de cette diapositive"
    // alert (constaté le 26/11/2026, retest D-016). They are skipped but
    // counted, so the UI can say so instead of dropping them silently.
    let skippedTitleOnly = 0;
    for (let i = 0; i < contentNums.length; i++) {
      const num = contentNums[i];
      const shapes = readShapes(docs[num]);
      const extracted = extractSlideContent(shapes);
      if (!extracted) continue;
      const entryText = [
        extracted.title,
        extracted.intro,
        ...extracted.items.map((it) => `${it.heading} ${it.body}`),
      ].join(" ");
      if (looksLikeDeptContactDuplicate(entryText)) continue;
      if (!extracted.intro && !extracted.items.length && !extracted.table && !extracted.imageRid) {
        skippedTitleOnly++;
        continue;
      }
      const image = await resolveSlideImage(pkg, num, extracted.imageRid);
      const entry = { num, ...extracted, image };
      if (image && window.PG_ILLUSTRATIONS) {
        const text = [entry.title, entry.intro, ...entry.items.map((it) => `${it.heading} ${it.body}`)].join(" ");
        await window.PG_ILLUSTRATIONS.addIllustration({
          label: entry.title || `Illustration slide ${num}`,
          text,
          bytes: image.bytes,
          ext: image.ext,
        });
      }
      if (i === contentNums.length - 1 && looksLikeClosing(entry.title)) {
        closing = entry;
      } else {
        contentSlides.push(entry);
      }
    }

    return { title, programme, contentSlides, closing, skippedTitleOnly, tokenize };
  }

  global.PG_SOURCE = {
    extractSourceModel,
    extractAllIllustrations,
    extractGeneratedDeckModel,
    tokenize,
    readShapes,
    pairItems,
  };
})(window);
