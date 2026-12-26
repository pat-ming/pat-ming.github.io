// The swarm build engine: fake cursors that build the page piece by piece as you scroll.
//
//   - every line of text is typed in by a cursor with a caret
//   - cards, bars and buttons are dragged out as wireframes, then filled in
//   - images start as a crossed placeholder box
//   - some pieces are built in the wrong spot, then picked up and dragged into place
//
// Nothing here knows about this site's markup: it walks whatever is inside the root element
// and works out the pieces itself. When it ends (or is skipped) the page's DOM is put back
// exactly as it was. The idea comes from Swarm by Joel Califa; the code is written for this site.

const ABORT = Symbol("swarm ended");
const SKIP = new Set(["SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TEMPLATE", "BR", "WBR"]);
// Built as one piece, never typed into.
const ATOMIC = new Set(["IMG", "SVG", "VIDEO", "CANVAS", "IFRAME", "PICTURE", "MJX-CONTAINER", "HR", "TABLE", "PRE"]);

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** The same "random" number every time for the same piece, so a page always builds the same way. */
const rnd = (i, salt) => {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const tagOf = (node) => node.tagName.toUpperCase();
const isAtomic = (node) =>
  ATOMIC.has(tagOf(node)) || node.getAttribute("aria-hidden") === "true" || node.dataset.swarm === "atomic";

function make(tag, className, parent) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

const CSS = `
.sw-stage{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2147483000}
.sw-cur{position:absolute;left:0;top:0;transition:opacity .3s}
.sw-cur.idle{opacity:0;transition:opacity .5s .8s}
.sw-cur svg{display:block;transform-origin:0 0;transition:transform .1s;filter:drop-shadow(0 1px 2px rgba(0,0,0,.55))}
.sw-cur.press svg{transform:scale(.8)}
.sw-tag{position:absolute;left:13px;top:17px;white-space:nowrap;border-radius:999px;padding:1px 7px;font:600 10px/15px system-ui,sans-serif}
.sw-caret{display:none;position:absolute;left:-1px;top:0;width:2px;border-radius:1px}
.sw-cur.typing svg{display:none}
.sw-cur.typing .sw-caret{display:block}
.sw-cur.typing .sw-tag{left:1px;top:-16px;border-radius:4px 4px 4px 0;padding:0 5px}
.sw-box{position:absolute;left:0;top:0;box-sizing:border-box;border:1px solid currentColor;background-color:rgba(150,170,255,.07)}
.sw-box.cross{background-image:linear-gradient(to top right,transparent calc(50% - .6px),currentColor,transparent calc(50% + .6px)),linear-gradient(to bottom right,transparent calc(50% - .6px),currentColor,transparent calc(50% + .6px))}
.sw-box i{position:absolute;width:7px;height:7px;box-sizing:border-box;background:#fff;border:1px solid currentColor}
.sw-box i:nth-of-type(1){left:-4px;top:-4px}.sw-box i:nth-of-type(2){right:-4px;top:-4px}
.sw-box i:nth-of-type(3){left:-4px;bottom:-4px}.sw-box i:nth-of-type(4){right:-4px;bottom:-4px}
.sw-box b{position:absolute;left:50%;top:100%;margin-top:5px;transform:translateX(-50%);white-space:nowrap;border-radius:3px;padding:1px 5px;background:currentColor;font:500 10px/14px ui-monospace,SFMono-Regular,Menlo,monospace}
.sw-box b span{color:#05060a}
.sw-guide{position:absolute;background:#ff4d9d}
.sw-guide.v{top:0;bottom:0;width:1px}.sw-guide.h{left:0;right:0;height:1px}
.sw-hud{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483001;display:flex;align-items:center;gap:12px;padding:6px 6px 6px 14px;border:1px solid rgba(255,255,255,.13);border-radius:999px;background:rgba(8,10,16,.84);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#d6d6d6;font:500 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;white-space:nowrap;transition:opacity .4s}
.sw-dots{display:flex;gap:3px}.sw-dots span{width:7px;height:7px;border-radius:50%}
.sw-bar{width:90px;height:3px;border-radius:2px;overflow:hidden;background:rgba(255,255,255,.13)}
.sw-bar i{display:block;height:100%;width:0;background:#9db8ff;transition:width .2s}
.sw-hud button{all:unset;cursor:pointer;padding:6px 12px;border-radius:999px;background:rgba(255,255,255,.09);color:#fff;font:inherit}
.sw-hud button:hover{background:rgba(255,255,255,.18)}
.sw-hud button:focus-visible{outline:2px solid #9db8ff}
@media (max-width:600px){.sw-bar,.sw-dots{display:none}}
@media print{.sw-stage,.sw-hud{display:none}}
`;

/** Is anything painted behind this element's content: a fill, a full border or a shadow? */
function decorated(cs) {
  if (cs.backgroundImage !== "none" || cs.boxShadow !== "none") return true;
  const m = cs.backgroundColor.match(/^rgba?\(([^)]+)\)$/);
  const parts = m ? m[1].split(/[,/\s]+/).filter(Boolean) : null;
  if (!parts || parts.length < 4 || parseFloat(parts[3]) > 0.01) {
    if (cs.backgroundColor !== "transparent" && (!parts || parts.length < 4 || parseFloat(parts[3]) > 0.01)) return true;
  }
  const w = (side) => parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== "none";
  return w("Top") && w("Bottom") && w("Left");
}

/**
 * Walks the root and lists the pieces to build, in reading order.
 *   text:  an element holding a run of text (a heading, a paragraph, a link). Typed in.
 *   box:   an element with a background or border that holds other pieces. Drawn, then filled.
 *   media: an image, an equation, anything built as one piece. Placed as a crossed box.
 */
function plan(root) {
  const tasks = [];
  const wrappers = []; // spans added around loose text, removed again at the end
  const add = (node, kind, parent, cs, rect) => {
    const i = tasks.length;
    const movable =
      cs.display !== "inline" &&
      cs.transform === "none" &&
      !["sticky", "fixed"].includes(cs.position) &&
      rect.width < innerWidth * 0.72 &&
      rect.height < innerHeight * 0.6;
    const chance = kind === "media" ? 0.5 : 0.3;
    const reach = innerWidth < 700 ? 50 : 130;
    const move =
      movable && rnd(i, 1) < chance
        ? {
            dx: (rnd(i, 2) < 0.5 ? -1 : 1) * (reach * 0.3 + rnd(i, 3) * reach),
            dy: (rnd(i, 4) < 0.5 ? -1 : 1) * (14 + rnd(i, 5) * 44),
          }
        : null;
    const task = { i, el: node, kind, parent, move, deco: kind === "text" && decorated(cs), seen: false, taken: false, built: false };
    tasks.push(task);
    return task;
  };

  const visit = (node, parent) => {
    if (SKIP.has(tagOf(node)) || node.hasAttribute("data-swarm-ignore")) return;
    const cs = getComputedStyle(node);
    // (Not checking visibility: the whole body is still hidden while this runs.)
    if (cs.display === "none" || cs.display === "contents") {
      if (cs.display === "contents") for (const kid of [...node.children]) visit(kid, parent);
      return;
    }
    const rect = node.getBoundingClientRect();
    const sized = rect.width > 0 && rect.height > 0;
    if (isAtomic(node)) {
      if (sized) add(node, "media", parent, cs, rect);
      return;
    }
    const kids = [...node.children].filter((k) => !SKIP.has(tagOf(k)));
    const texts = [...node.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
    const hasBlockKid = kids.some((k) => {
      const d = getComputedStyle(k).display;
      return !d.startsWith("inline") && d !== "contents" && d !== "none";
    });
    if (texts.length && !hasBlockKid) {
      if (sized) add(node, "text", parent, cs, rect);
      return;
    }
    if (!kids.length) {
      if (sized && decorated(cs)) add(node, "box", parent, cs, rect);
      return;
    }
    const me = sized && decorated(cs) ? add(node, "box", parent, cs, rect) : parent;
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.ELEMENT_NODE) visit(child, me);
      else if (child.nodeType === Node.TEXT_NODE && child.data.trim()) {
        // Text sitting loose between blocks gets a span of its own, so it can be typed too.
        const span = document.createElement("span");
        child.replaceWith(span);
        span.appendChild(child);
        wrappers.push(span);
        const r = span.getBoundingClientRect();
        if (r.width && r.height) add(span, "text", me, getComputedStyle(span), r);
      }
    }
  };
  for (const kid of [...root.children]) visit(kid, null);
  return { tasks, wrappers };
}

/** Where typing may pause inside a string: after every character, but a run of spaces is one stop. */
function stops(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && /\s/.test(text[i]) && /\s/.test(text[i - 1])) continue;
    out.push(i + 1);
  }
  if (out[out.length - 1] !== text.length) out.push(text.length);
  return out;
}

/**
 * @param {Element} root
 * @param {{agents: {name?:string,color:string,text?:string}[], phoneAgents?: number, speed?: number, onDone?: () => void}} options
 *   An agent with no name is a bare cursor with no tag.
 * @returns {{finished: Promise<void>, finish(): void}}
 */
export function swarmBuild(root, options) {
  const speed = options.speed > 0 ? options.speed : 1;
  const agents = options.agents.slice(0, innerWidth < 700 ? (options.phoneAgents ?? 8) : options.agents.length);

  const { tasks, wrappers } = plan(root);
  if (!tasks.length) {
    options.onDone?.();
    return { finished: Promise.resolve(), finish() {} };
  }

  let done = false; // finish() was called: every tween jumps to its end
  let ended = false;
  let built = 0;
  let resolveFinished;
  const finished = new Promise((r) => (resolveFinished = r));

  // ---- hide every piece, remembering the inline styles we touch ----
  const typing = new Set(); // undo functions for text that is mid-typing
  for (const t of tasks) {
    const s = t.el.style;
    t.saved = { visibility: s.visibility, opacity: s.opacity, transform: s.transform, transition: s.transition };
    s.visibility = "hidden";
  }
  const show = (t) => (t.el.style.visibility = t.saved.visibility);
  /** Drops the empty style="" that setting and clearing inline styles leaves behind. */
  const tidy = (node) => node.getAttribute("style") === "" && node.removeAttribute("style");
  const restoreAll = () => {
    typing.forEach((undo) => undo());
    typing.clear();
    for (const t of tasks) {
      Object.assign(t.el.style, t.saved);
      tidy(t.el);
    }
    for (const span of wrappers) span.replaceWith(...span.childNodes);
  };

  // ---- the layer the cursors, wireframes and status bar live in ----
  const style = make("style", "", document.head);
  style.textContent = CSS;
  const stage = make("div", "sw-stage", document.body);
  stage.setAttribute("aria-hidden", "true");
  stage.setAttribute("data-swarm-ignore", "");
  const hud = make("div", "sw-hud", document.body);
  hud.setAttribute("data-swarm-ignore", "");
  const dots = make("span", "sw-dots", hud);
  agents.slice(0, 8).forEach((a) => (make("span", "", dots).style.background = a.color));
  const status = make("span", "", hud);
  const barFill = make("i", "", make("span", "sw-bar", hud));
  const skip = make("button", "", hud);
  skip.type = "button";
  skip.textContent = "Skip";
  let waiting = 0; // cursors with nothing in view to build
  const updateHud = () => {
    const stalled = waiting >= cursors.length && built < tasks.length;
    status.textContent = stalled
      ? `${built}/${tasks.length} layers · scroll to build more ↓`
      : `${agents.length} agents · ${built}/${tasks.length} layers`;
    barFill.style.width = `${(built / tasks.length) * 100}%`;
  };

  // ---- one loop drives every tween, cursor and wireframe ----
  const active = new Set();
  const overlays = new Set(); // { node, rect() } wireframes that follow the page
  let frame = 0;
  let last = 0;
  const tween = (seconds, fn = () => {}) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ABORT);
      if (done) {
        fn(1);
        return resolve();
      }
      active.add({ t: 0, d: Math.max(1, seconds * 1000), fn, resolve, reject });
    });
  const render = () => {
    for (const c of cursors) {
      if (c.pin) Object.assign(c, c.pin());
      c.node.style.transform = `translate3d(${c.x}px,${c.y}px,0)`;
      if (c.h) c.caret.style.height = `${c.h}px`;
    }
    for (const o of overlays) {
      const r = o.rect();
      o.node.style.transform = `translate3d(${r.left}px,${r.top}px,0)`;
      o.node.style.width = `${r.width}px`;
      o.node.style.height = `${r.height}px`;
      if (o.badge) {
        const w = Math.round(r.width);
        const h = Math.round(r.height);
        o.badge.parentElement.style.visibility = w > 30 && h > 0 ? "" : "hidden";
        o.badge.textContent = `${w} × ${h}`;
      }
    }
  };
  const tick = (now) => {
    // Clamped so a tab coming back from the background doesn't jump to the end.
    const dt = last ? Math.min(now - last, 100) * speed : 0;
    last = now;
    for (const tw of [...active]) {
      tw.t = Math.min(1, tw.t + dt / tw.d);
      tw.fn(tw.t);
      if (tw.t >= 1) {
        active.delete(tw);
        tw.resolve();
      }
    }
    render();
    frame = requestAnimationFrame(tick);
  };

  // ---- cursors ----
  const cursors = agents.map((agent, a) => {
    const node = make("div", "sw-cur", stage);
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const path = document.createElementNS(ns, "path");
    Object.entries({ width: 16, height: 20, viewBox: "0 0 16 20" }).forEach(([k, v]) => svg.setAttribute(k, v));
    Object.entries({
      d: "M1.5 1.5v15l4-4 3 6.2 2.6-1.2-3-6.1h5.6z",
      fill: agent.color,
      stroke: "#fff",
      "stroke-width": 1.5,
      "stroke-linejoin": "round",
    }).forEach(([k, v]) => path.setAttribute(k, v));
    svg.appendChild(path);
    node.appendChild(svg);
    const caret = make("div", "sw-caret", node);
    caret.style.background = agent.color;
    if (agent.name) {
      const tag = make("span", "sw-tag", node);
      tag.textContent = agent.name;
      tag.style.background = agent.color;
      tag.style.color = agent.text ?? "#fff";
    }
    // Fan in from around the edge of the screen.
    const angle = (a / agents.length) * Math.PI * 2 + 0.6;
    const offstage = () => {
      const reach = Math.hypot(innerWidth, innerHeight) * 0.62;
      return { x: innerWidth / 2 + Math.cos(angle) * reach, y: innerHeight / 2 + Math.sin(angle) * reach };
    };
    return { agent, node, caret, offstage, pin: null, h: 0, ...offstage() };
  });

  /** Moves a cursor to a point that may itself be moving (the page scrolls under it). */
  const travel = async (c, point, seconds) => {
    const from = { x: c.x, y: c.y };
    c.pin = null;
    const to = point();
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    await tween(seconds ?? clamp(0.18 + dist / 2600, 0.22, 0.55), (t) => {
      const p = point();
      c.x = lerp(from.x, p.x, ease(t));
      c.y = lerp(from.y, p.y, ease(t));
    });
    c.pin = point;
  };

  const overlay = (c, rect, { cross = false, badge = true } = {}) => {
    const node = make("div", cross ? "sw-box cross" : "sw-box", stage);
    node.style.color = c.agent.color;
    for (let i = 0; i < 4; i++) make("i", "", node);
    const o = { node, rect, badge: null };
    if (badge) o.badge = make("span", "", make("b", "", node));
    overlays.add(o);
    return o;
  };
  const dismiss = (o, seconds = 0.22) =>
    tween(seconds, (t) => (o.node.style.opacity = String(1 - t)))
      .catch(() => {})
      .finally(() => {
        overlays.delete(o);
        o.node.remove();
      });

  /** The cursor drags a wireframe out over the piece. Sometimes it misjudges the size and fixes it. */
  async function drawFrame(c, t, { cross = false, quick = false } = {}) {
    const rect = () => t.el.getBoundingClientRect();
    await travel(c, () => ({ x: rect().left, y: rect().top }));
    let fx = 0;
    let fy = 0;
    const o = overlay(c, () => {
      const r = rect();
      return { left: r.left, top: r.top, width: r.width * fx, height: r.height * fy };
    }, { cross });
    c.pin = () => {
      const r = rect();
      return { x: r.left + r.width * fx, y: r.top + r.height * fy };
    };
    c.node.classList.add("press");
    const r = rect();
    const area = Math.min(1, (r.width * r.height) / (innerWidth * innerHeight));
    const seconds = quick ? 0.2 : 0.3 + area * 0.55;
    if (!quick && rnd(t.i, 6) < 0.35) {
      const ax = 0.6 + rnd(t.i, 7) * 0.25;
      const ay = 0.5 + rnd(t.i, 8) * 0.3;
      await tween(seconds * 0.75, (u) => ((fx = ease(u) * ax), (fy = ease(u) * ay)));
      await tween(0.14);
      await tween(0.26, (u) => ((fx = lerp(ax, 1, ease(u))), (fy = lerp(ay, 1, ease(u)))));
    } else {
      await tween(seconds, (u) => (fx = fy = ease(u)));
    }
    c.node.classList.remove("press");
    return o;
  }

  /** The cursor types the piece's text in, working through links, emphasis and equations in order. */
  async function type(c, t) {
    const node = t.el;
    const units = []; // text runs to type and one-piece elements to drop in, in reading order
    const hidden = []; // inline elements kept hidden until the caret reaches them
    const walk = (parent) => {
      for (const child of [...parent.childNodes]) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (!child.data.trim()) continue;
          const wrap = document.createElement("span");
          const typed = document.createTextNode("");
          const rest = document.createElement("span");
          rest.style.visibility = "hidden";
          rest.textContent = child.data;
          wrap.append(typed, rest);
          child.replaceWith(wrap);
          const at = stops(child.data);
          units.push({ original: child, wrap, typed, rest, text: child.data, at, n: at.length });
        } else if (child.nodeType === Node.ELEMENT_NODE && !SKIP.has(tagOf(child))) {
          hidden.push([child, child.style.visibility]);
          child.style.visibility = "hidden";
          if (isAtomic(child)) units.push({ atom: child, n: 6 });
          else walk(child);
        }
      }
    };
    walk(node);
    const undo = () => {
      for (const u of units) if (u.wrap?.isConnected) u.wrap.replaceWith(u.original);
      for (const [child, visibility] of hidden) {
        child.style.visibility = visibility;
        tidy(child);
      }
    };
    typing.add(undo);

    // Shows the inline elements around a unit (a link, a pill) once typing gets there.
    const reveal = (u) => {
      for (let p = u.atom ?? u.wrap.parentElement; p && p !== node; p = p.parentElement) {
        const entry = hidden.find(([child]) => child === p);
        if (entry) p.style.visibility = entry[1];
      }
    };
    const total = units.reduce((sum, u) => sum + u.n, 0);
    let index = 0; // the unit being typed
    let before = 0; // stops in the units already finished
    const advance = (k) => {
      while (index < units.length) {
        const u = units[index];
        reveal(u);
        const into = Math.min(u.n, k - before);
        if (!u.atom) {
          const cut = into > 0 ? u.at[into - 1] : 0;
          u.typed.data = u.text.slice(0, cut);
          u.rest.textContent = u.text.slice(cut);
        }
        if (into < u.n) break;
        before += u.n;
        index++;
      }
    };

    // The caret sits after the last typed character.
    const range = document.createRange();
    let offset = { x: 0, y: 0, h: parseFloat(getComputedStyle(node).fontSize) * 1.2 };
    const caret = () => {
      const base = node.getBoundingClientRect();
      const u = units[Math.min(index, units.length - 1)];
      let r = null;
      if (u?.atom) r = u.atom.getBoundingClientRect();
      else if (u?.typed.length) {
        range.setStart(u.typed, u.typed.length - 1);
        range.setEnd(u.typed, u.typed.length);
        const rects = range.getClientRects();
        r = rects[rects.length - 1];
      }
      if (r && r.height) offset = { x: r.right - base.left, y: r.top - base.top, h: r.height };
      return { x: base.left + offset.x, y: base.top + offset.y, h: offset.h };
    };

    show(t);
    await travel(c, caret, 0.16);
    c.node.classList.add("typing");
    const seconds = clamp(total * 0.013, 0.3, 2);
    await tween(seconds, (u) => advance(Math.round(u * total)));
    advance(total);
    c.node.classList.remove("typing");
    c.h = 0;
    const end = caret();
    c.pin = () => {
      const base = node.getBoundingClientRect();
      return { x: base.left + offset.x, y: base.top + offset.y, h: 0 };
    };
    Object.assign(c, { x: end.x, y: end.y });
    typing.delete(undo);
    undo();
  }

  /** The piece was built off to one side: the cursor picks it up and drags it home. */
  async function relocate(c, t, o) {
    const rect = () => t.el.getBoundingClientRect();
    let k = 1;
    await tween(0.12);
    if (!o) o = overlay(c, rect, { badge: false });
    else o.rect = rect;
    const grab = () => {
      const r = rect();
      return { x: r.left + Math.min(r.width / 2, 70), y: r.top + Math.min(r.height / 2, 22) };
    };
    await travel(c, grab, 0.24);
    c.node.classList.add("press");
    // Alignment guides at the edges it is heading for, as in a design tool.
    const guides = [make("div", "sw-guide v", stage), make("div", "sw-guide h", stage)];
    const guide = { node: guides[0], rect: () => ({ left: rect().left - t.move.dx * k, top: 0, width: 1, height: innerHeight }) };
    const guide2 = { node: guides[1], rect: () => ({ left: 0, top: rect().top - t.move.dy * k, width: innerWidth, height: 1 }) };
    overlays.add(guide).add(guide2);
    await tween(0.5, (u) => {
      k = 1 - ease(u);
      t.el.style.transform = `translate(${t.move.dx * k}px,${t.move.dy * k}px)`;
    });
    t.el.style.transform = t.saved.transform;
    c.node.classList.remove("press");
    await tween(0.14);
    for (const g of [guide, guide2]) {
      overlays.delete(g);
      g.node.remove();
    }
    return o;
  }

  async function build(c, t) {
    const s = t.el.style;
    if (t.move) {
      // Keep it on screen, so it never adds a sideways scrollbar.
      const r = t.el.getBoundingClientRect();
      t.move.dx = clamp(t.move.dx, 8 - r.left, innerWidth - 8 - r.right);
      if (r.top + t.move.dy < 4) t.move.dy = Math.abs(t.move.dy);
      s.transition = "none";
      s.transform = `translate(${t.move.dx}px,${t.move.dy}px)`;
    }
    let o = null;
    if (t.kind === "text") {
      if (t.deco) o = await drawFrame(c, t, { quick: true });
      if (o && !t.move) {
        dismiss(o);
        o = null;
      }
      await type(c, t);
    } else {
      o = await drawFrame(c, t, { cross: t.kind === "media" });
      if (t.kind === "media") await tween(0.12);
      show(t);
      await tween(0.28, (u) => (s.opacity = String(u)));
      s.opacity = t.saved.opacity;
      if (o) o.node.classList.remove("cross");
    }
    if (t.move) o = await relocate(c, t, o);
    s.transition = t.saved.transition;
    if (o) dismiss(o);
    t.built = true;
    built++;
    updateHud();
    wake();
  }

  // ---- scheduling: a cursor takes a nearby piece that is in view and whose container is built ----
  const wakers = new Set();
  const wake = () => {
    wakers.forEach((r) => r());
    wakers.clear();
  };
  const next = async (c) => {
    for (;;) {
      if (ended) throw ABORT;
      const ready = tasks.filter((t) => !t.taken && (done || t.seen) && (!t.parent || t.parent.built)).slice(0, Math.max(6, agents.length));
      if (ready.length) {
        let best = ready[0];
        if (!done) {
          const dist = (t) => {
            const r = t.el.getBoundingClientRect();
            return Math.hypot(r.left - c.x, r.top - c.y) + (t.i - ready[0].i) * 60;
          };
          for (const t of ready) if (dist(t) < dist(best)) best = t;
        }
        best.taken = true;
        return best;
      }
      if (tasks.every((t) => t.taken)) return null;
      waiting++;
      c.node.classList.add("idle");
      updateHud();
      await new Promise((r) => wakers.add(r));
      waiting--;
      c.node.classList.remove("idle");
    }
  };

  // A piece counts as in view once its top is above the 90% line. One that is already wholly
  // above the screen (a fast scroll, an anchor link) is shown at once, with no cursor.
  let queued = false;
  const look = () => {
    queued = false;
    if (ended) return;
    let changed = false;
    const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    for (const t of tasks) {
      if (t.taken) continue;
      const r = t.el.getBoundingClientRect();
      if (r.bottom < 0) {
        show(t);
        t.seen = t.taken = t.built = true;
        built++;
        changed = true;
      } else if (!t.seen && r.top < innerHeight * (atEnd ? 1 : 0.9)) {
        t.seen = true;
        changed = true;
      }
    }
    if (changed) {
      updateHud();
      wake();
    }
  };
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(look);
  };
  addEventListener("scroll", schedule, { passive: true });
  addEventListener("resize", schedule);
  const resized = new ResizeObserver(schedule); // late images and equations move pieces without a scroll
  resized.observe(document.body);

  const end = () => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    active.forEach((tw) => tw.reject(ABORT));
    active.clear();
    wake();
    removeEventListener("scroll", schedule);
    removeEventListener("resize", schedule);
    resized.disconnect();
    restoreAll();
    stage.remove();
    hud.remove();
    style.remove();
    options.onDone?.();
    resolveFinished();
  };

  const finish = () => {
    if (ended || done) return;
    done = true;
    wake();
    for (const tw of [...active]) {
      active.delete(tw);
      tw.fn(1);
      tw.resolve();
    }
  };
  skip.addEventListener("click", finish);

  async function run() {
    look();
    updateHud();
    frame = requestAnimationFrame(tick);
    await Promise.all(
      cursors.map(async (c, a) => {
        await tween(a * 0.1);
        for (let t = await next(c); t; t = await next(c)) await build(c, t);
      }),
    );
    hud.style.opacity = "0";
    await Promise.all(cursors.map((c, a) => tween(a * 0.04).then(() => travel(c, c.offstage, 0.7))));
  }
  run().then(end, (error) => {
    if (error !== ABORT) console.error("swarm:", error);
    end();
  });

  return { finished, finish };
}
