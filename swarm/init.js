// Starts the swarm build: fake cursors drag out each block of the page, then it fills in.
// Blocks below the fold wait until you scroll to them. The engine is swarm-build.js
// (MIT, github.com/habom2310/swarm-build), with one small patch marked PATCHED in that file.
import { swarmBuildPage } from "./swarm-build.js?v=3";

// EDIT: which pieces of a page the cursors build, top to bottom. A block inside another
// block (a paragraph inside a card) waits for the outer one to be drawn first.
const BLOCKS = [
  ".topbar .brand",
  ".topbar .mainnav",
  ".hero-inner > div:not(.portrait) > *",
  ".portrait",
  ".page-hero .wrap > *",
  ".marquee",
  "main h2",
  "main .card",
  "main .card > *",
  "main .entry",
  "main .entry > *",
  "main section > .btn",
  "footer p",
].join(", ");

// EDIT: the cursors. `text` is the colour of the name on its tag.
const AGENTS = [
  { name: "Planner", color: "#9db8ff", text: "#05060a" },
  { name: "Builder", color: "#ff8fa3", text: "#05060a" },
  { name: "Verifier", color: "#7ee0b5", text: "#05060a" },
  { name: "Critic", color: "#ffd27a", text: "#05060a" },
  { name: "Retriever", color: "#c9a2ff", text: "#05060a" },
  { name: "Scout", color: "#6fd6e8", text: "#05060a" },
];

const root = document.documentElement;
const reveal = () => root.classList.remove("swarm-pending");

// The page showed itself after the 4s CSS fallback: too late to build it.
const fallbackShown = () =>
  document.body.getAnimations().some((a) => a.animationName === "swarm-build-fallback" && a.playState === "finished");

// On the blog, MathJax rewrites the equations after load. Wait for it, so the build
// doesn't type into a paragraph MathJax is about to change.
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

  const skip = document.createElement("button");
  skip.type = "button";
  skip.className = "swarm-skip";
  skip.textContent = "Skip build";
  const onKey = (e) => e.key === "Escape" && swarm.finish();
  const cleanup = () => {
    skip.remove();
    removeEventListener("keydown", onKey);
  };

  const swarm = swarmBuildPage(BLOCKS, { agents: AGENTS, speed: 1.6, typeSpeed: 1.5, onDone: cleanup });
  reveal(); // every block is hidden by the swarm now, so the page itself can show
  skip.addEventListener("click", () => swarm.finish());
  addEventListener("keydown", onKey);
  document.body.appendChild(skip);
  swarm.finished.then(cleanup);
}

start().catch((error) => {
  console.error("swarm:", error);
  reveal();
});
