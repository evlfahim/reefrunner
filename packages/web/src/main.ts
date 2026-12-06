/**
 * ReefRunner web shell — step 11 replaces this with the real renderer and
 * fixed-timestep loop. For now it proves the DOM/canvas wiring and that the
 * core package imports cleanly from the browser bundle.
 */

import { coreInfo } from '@reefrunner/core';

function main(): void {
  const canvas = document.querySelector<HTMLCanvasElement>('#reef-canvas');
  if (!canvas) {
    throw new Error('ReefRunner: #reef-canvas not found');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ReefRunner: 2D context unavailable');
  }

  const info = coreInfo();

  function draw(c: HTMLCanvasElement, g: CanvasRenderingContext2D): void {
    c.width = c.clientWidth;
    c.height = c.clientHeight;
    g.fillStyle = '#04121f';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#7fd8e8';
    g.font = '16px monospace';
    g.fillText(
      `${info.name} v${info.version} — scaffold OK (dt=${info.fixedDt.toFixed(4)}s)`,
      16,
      28,
    );
  }

  draw(canvas, ctx);
  window.addEventListener('resize', () => {
    draw(canvas, ctx);
  });
}

main();