import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Animated background: two slow colour blobs, a faint grid and falling particles.
 * Pure CSS, so it costs nothing on the server and respects reduced motion.
 * Place it as the first child of a layout whose root has `isolation: isolate`.
 */
@Component({
  selector: 'app-ambient-bg',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
    <div class="blob blob--a"></div>
    <div class="blob blob--b"></div>
    <div class="blob blob--c"></div>
    <div class="grid"></div>
    @for (p of particles; track $index) {
      <i
        class="dot"
        [style.left.%]="p.x"
        [style.animation-delay.s]="p.delay"
        [style.animation-duration.s]="p.duration"
      ></i>
    }
  `,
  styles: `
    :host {
      position: fixed;
      inset: 0;
      z-index: -1;
      overflow: hidden;
      pointer-events: none;
    }

    .blob {
      position: absolute;
      width: 46vw;
      height: 46vw;
      min-width: 420px;
      min-height: 420px;
      border-radius: 50%;
      filter: blur(70px);
      opacity: 0.6;
      animation: drift 22s ease-in-out infinite alternate;
    }

    .blob--a {
      left: -12vw;
      top: -16vw;
      background: radial-gradient(circle, rgba(2, 103, 184, 0.55), transparent 65%);
    }

    .blob--b {
      right: -16vw;
      top: 28vh;
      background: radial-gradient(circle, rgba(78, 222, 163, 0.16), transparent 65%);
      animation-duration: 28s;
      animation-direction: alternate-reverse;
    }

    .blob--c {
      left: 30vw;
      bottom: -30vw;
      background: radial-gradient(circle, rgba(173, 198, 255, 0.14), transparent 65%);
      animation-duration: 34s;
    }

    .grid {
      position: absolute;
      inset: 0;
      background-size: 64px 64px;
      background-image:
        linear-gradient(rgba(173, 198, 255, 0.045) 1px, transparent 1px),
        linear-gradient(90deg, rgba(173, 198, 255, 0.045) 1px, transparent 1px);
      -webkit-mask-image: radial-gradient(ellipse at 50% 0%, #000 25%, transparent 72%);
      mask-image: radial-gradient(ellipse at 50% 0%, #000 25%, transparent 72%);
    }

    .dot {
      position: absolute;
      top: -10px;
      width: 2px;
      height: 2px;
      border-radius: 50%;
      background: var(--clr-accent);
      box-shadow: 0 0 6px rgba(173, 198, 255, 0.8);
      opacity: 0;
      animation: fall linear infinite;
    }

    .dot:nth-child(3n) {
      background: var(--clr-online);
      box-shadow: 0 0 6px rgba(78, 222, 163, 0.8);
    }

    @keyframes drift {
      to {
        transform: translate(8vw, 6vh) scale(1.15);
      }
    }

    @keyframes fall {
      10%,
      85% {
        opacity: 0.55;
      }
      to {
        transform: translateY(105vh);
        opacity: 0;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .dot {
        display: none;
      }
    }
  `,
})
export class AmbientBgComponent {
  protected readonly particles = Array.from({ length: 26 }, (_, i) => ({
    x: (i * 37 + 7) % 100,
    delay: -((i * 1.7) % 16),
    duration: 12 + ((i * 5) % 11),
  }));
}
