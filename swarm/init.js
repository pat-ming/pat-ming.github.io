// Starts the swarm build on this page: fake cursors type the text, draw the cards and drag
// pieces into place as you scroll. The engine is swarm/engine.js. swarm/boot.js decides
// whether it plays at all (once per page per browser session; add ?swarm=1 to replay).
import { swarmBuild } from "./engine.js?v=3";

// EDIT: the cursors that carry a name tag. `text` is the colour of the name on the tag.
const NAMED = [
  { name: "Planner", color: "#9db8ff", text: "#05060a" },
  { name: "Builder", color: "#ff8fa3", text: "#05060a" },
  { name: "Verifier", color: "#7ee0b5", text: "#05060a" },
  { name: "Critic", color: "#ffd27a", text: "#05060a" },
  { name: "Retriever", color: "#c9a2ff", text: "#05060a" },
  { name: "Scout", color: "#6fd6e8", text: "#05060a" },
  { name: "Typesetter", color: "#ffab73", text: "#05060a" },
  { name: "Layout", color: "#b6f27a", text: "#05060a" },
];

// EDIT: how many cursors in total. Those past the named ones are bare cursors with no tag.
const CURSORS = 18; // on a computer
const CURSORS_PHONE = 8;

const AGENTS = Array.from({ length: CURSORS }, (_, i) => NAMED[i] ?? { color: NAMED[i % NAMED.length].color });

// EDIT: 1 is the normal pace, 2 is twice as fast.
const SPEED = 1;

const root = document.documentElement;
const reveal = () => root.classList.remove("swarm-pending");

// The page showed itself after the 4s CSS fallback: too late to build it.
const fallbackShown = () =>
  document.body.getAnimations().some((a) => a.animationName === "swarm-build-fallback" && a.playState === "finished");

// On the blog, MathJax rewrites the equations after load. Wait for it, so the build
// works on the finished equations and not the raw TeX.
async function mathReady() {
  if (!document.querySelector('script[src*="mathjax"]')) return;
  if (document.readyState !== "complete") await new Promise((r) => addEventListener("load", r, { once: true }));
  await window.MathJax?.startup?.promise;
}

async function start() {
  if (!root.classList.contains("swarm-pending")) return;
  try {
    await mathReady();
  } catch {
    /* build anyway */
  }
  if (fallbackShown()) return reveal();

  try {
    sessionStorage.setItem("swarm:" + location.pathname, "1");
  } catch {
    /* storage blocked: it replays next time */
  }

  const onKey = (e) => e.key === "Escape" && swarm.finish();
  const swarm = swarmBuild(document.body, {
    agents: AGENTS,
    phoneAgents: CURSORS_PHONE,
    speed: SPEED,
    onDone: () => removeEventListener("keydown", onKey),
  });
  reveal(); // every piece is hidden by the swarm now, so the page itself can show
  addEventListener("keydown", onKey);
}

start().catch((error) => {
  console.error("swarm:", error);
  reveal();
});
