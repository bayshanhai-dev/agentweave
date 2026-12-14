const menu = document.querySelector("#menu");
const nav = document.querySelector("nav");
function toggleMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
  nav.classList.toggle("open", open);
  menu.textContent = open ? "×" : "☰";
}
menu.onclick = () => toggleMenu(!nav.classList.contains("open"));
nav.onclick = () => toggleMenu(false);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    toggleMenu(false);
    menu.focus();
  }
});
matchMedia("(min-width:851px)").onchange = () => toggleMenu(false);

const agents = [...document.querySelectorAll(".agents button")];
const details = document.querySelectorAll(".control p");
const threads = document.querySelector("#threads");
const compact = matchMedia("(max-width:650px)");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const routes = [...threads.querySelectorAll("path")];
const originals = routes.map((route) => route.getAttribute("d"));
const mobile = [
  "M-20 62Q82 65 216 195C352 327 391 81 554 81S745 195 886 195S1094 81 1224 81Q1368 81 1460 183",
  "M-20 242C240 260 264 25 554 81S701 258 886 195S1110 31 1224 81S1371 62 1460 43",
  "M-20 32C234 32 331 195 470 143S678 56 886 195S1131 229 1224 81Q1310 7 1460 99",
  "M-20 165C119 48 234 242 432 170S682 27 886 155S1103 48 1224 81S1340 238 1460 188",
];
const ns = threads.namespaceURI;
const group = threads.querySelector("g");
const bundles = routes.map((route, i) => {
  const bundle = document.createElementNS(ns, "g");
  group.append(bundle);
  bundle.append(route);
  for (const offset of [-12, -6, 6, 12]) {
    const strand = document.createElementNS(ns, "use");
    strand.setAttribute("href", "#t" + i);
    strand.setAttribute("y", offset);
    strand.setAttribute("opacity", ".62");
    bundle.append(strand);
  }
  return bundle;
});
// A small packet travels between the sender and receiver along the selected thread.
const packet = document.createElementNS(ns, "ellipse");
packet.setAttribute("vector-effect", "non-scaling-stroke");
packet.setAttribute("stroke", "#fdfbf4");
packet.setAttribute("stroke-width", "3");
threads.append(packet);
let current = 0,
  frame;
function selectRole(index) {
  current = index;
  agents.forEach((item, i) => {
    item.setAttribute("aria-pressed", String(index === i));
    details[i].hidden = index !== i;
    bundles[i].setAttribute("opacity", index === i ? "1" : ".5");
  });
  document.querySelector("#step").textContent = "0" + (index + 1) + " / 04";
  const route = routes[index];
  group.append(bundles[index]);
  packet.setAttribute("fill", route.getAttribute("stroke"));
  const length = route.getTotalLength();
  // Convert node x positions into distances along the monotonic curve.
  function distance(x) {
    let low = 0,
      high = length;
    for (let i = 0; i < 15; i++) {
      const mid = (low + high) / 2;
      if (route.getPointAtLength(mid).x < x) low = mid;
      else high = mid;
    }
    return high;
  }
  const positions = [216, 554, 886, 1224, 1450];
  const from = distance(positions[index]),
    to = distance(positions[index + 1]);
  cancelAnimationFrame(frame);
  const start = performance.now();
  function travel(now) {
    const progress = reduced.matches
      ? 0.56
      : Math.min(1, Math.max(0, (now - start) / 1900));
    const point = route.getPointAtLength(from + (to - from) * progress);
    packet.setAttribute("cx", point.x);
    packet.setAttribute("cy", point.y);
    packet.setAttribute("rx", (8 * 1440) / threads.clientWidth);
    packet.setAttribute("ry", (8 * 300) / threads.clientHeight);
    if (!reduced.matches && progress < 1) frame = requestAnimationFrame(travel);
  }
  travel(start);
}
function layout() {
  routes.forEach((path, i) =>
    path.setAttribute("d", compact.matches ? mobile[i] : originals[i]),
  );
  selectRole(current);
}
compact.onchange = layout;
reduced.onchange = layout;
agents.forEach((item, i) => (item.onclick = () => selectRole(i)));
document.querySelector("#prev").onclick = () => selectRole((current + 3) % 4);
document.querySelector("#next").onclick = () => selectRole((current + 1) % 4);
layout();
const tabs = document.querySelectorAll(".tabs button");
const screen = document.querySelector(".screen");
const shot = screen.querySelector("img");
const assignments = document.querySelector(".assignments");
tabs.forEach(
  (tab) =>
    (tab.onclick = () => {
      tabs.forEach((button) =>
        button.setAttribute("aria-pressed", String(button === tab)),
      );
      assignments.hidden = tab.dataset.image !== "models";
      screen.href = shot.src = "images/feature-" + tab.dataset.image + ".jpg";
      shot.alt = tab.textContent;
    }),
);
const copy = document.querySelectorAll("[data-zh]");
const title = document.title;
const meta = document.querySelector("meta[name=description]");
const description = meta.content;
copy.forEach((node) => (node.dataset.en = node.textContent));
document.querySelector("#language").onclick = () => {
  const chinese = document.documentElement.lang === "en";
  document.documentElement.lang = chinese ? "zh-Hans" : "en";
  copy.forEach(
    (node) => (node.textContent = chinese ? node.dataset.zh : node.dataset.en),
  );
  document.title = chinese ? "AgentWeave · 让 AI 智能体一起干活" : title;
  meta.content = chinese
    ? document.querySelector(".intro p").textContent
    : description;
  shot.alt = document.querySelector(".tabs [aria-pressed=true]").textContent;
};
const audio = document.querySelector(".audio");
for (let i = 0; i < 85; i++) {
  const bar = document.createElement("i");
  bar.style.height =
    10 + Math.abs(Math.sin(i * 0.27) * Math.cos(i * 1.77)) * 108 + "px";
  audio.append(bar);
}
