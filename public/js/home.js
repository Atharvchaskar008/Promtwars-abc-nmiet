// Landing page coordinator: the hero's pixel field and header tone, the live answer inside the
// MCP diagram, the plan configurator, live demos, scroll reveal and Cloudinary slots.
import { initConfigurator } from '/js/landing/configurator.js';
import { initDemos } from '/js/landing/demos.js';
import { initDiagramDemo } from '/js/landing/diagram.js';
import { byId } from '/js/lib/dom.js';
import { attachMedia, loadManifest } from '/js/lib/media.js';
import { initPixelField } from '/js/lib/pixel-field.js';

function initMotion() {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const nodes = [...document.querySelectorAll('.reveal')];
  if (reduced || typeof IntersectionObserver === 'undefined') {
    for (const node of nodes) node.classList.add('is-visible');
    return;
  }
  document.documentElement.classList.add('has-motion');
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12 },
  );
  for (const node of nodes) observer.observe(node);
}

/** Keeps the sticky header dark while the dark hero is still behind it, light below it. */
function initHeaderTone() {
  const header = document.querySelector('.site-header');
  const stage = document.querySelector('.hero-stage');
  if (!header || !stage) return;
  let queued = false;
  const update = () => {
    queued = false;
    header.classList.toggle('on-dark', stage.getBoundingClientRect().bottom > header.offsetHeight);
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(update);
  };
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  update();
}

initPixelField(byId('hero-field'), { seed: 9.1, bias: 0.02 });
initHeaderTone();
initConfigurator({
  onUsePlan: () => {
    location.assign('/app.html');
  },
});
initDiagramDemo();
initDemos();
initMotion();
loadManifest().then((manifest) => attachMedia(document, manifest));
