import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';

const LENGTH = 36; // seconds
const STAGE_WIDTH = 1152; // the scenes are drawn on a 1152 × 648 stage, then scaled to fit

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * 36-second product demo, made of HTML and CSS instead of a video file.
 * Every animation in the template is paused; its position comes from the CSS variable --t
 * (the current second). This component only moves --t forward, so play, pause, seek,
 * speed and chapters all come for free. Styles live in src/styles/_demo-video.scss.
 */
@Component({
  selector: 'app-demo-video',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './demo-video.html',
})
export class DemoVideoComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly player = viewChild.required<ElementRef<HTMLElement>>('player');
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');

  protected readonly length = LENGTH;
  protected readonly chapters = [
    { at: 0, label: 'Coller une URL' },
    { at: 7, label: 'Le tableau de bord' },
    { at: 16, label: 'Une panne' },
    { at: 23, label: 'Le diagnostic' },
    { at: 30, label: 'Retour à la normale' },
  ];

  protected readonly t = signal(0);
  protected readonly playing = signal(false);
  protected readonly speed = signal(1);
  protected readonly scale = signal(1);

  protected readonly chapter = computed(() =>
    this.chapters.reduce((current, c, i) => (this.t() >= c.at ? i : current), 0),
  );
  protected readonly time = computed(() => `${fmt(this.t())} / ${fmt(LENGTH)}`);
  protected readonly second = computed(() => Math.round(this.t()));
  protected readonly speedLabel = computed(() => `${String(this.speed()).replace('.', ',')} ×`);
  /** --t is rounded to 1/60 s so the template only re-renders once per frame at most. */
  protected readonly tVar = computed(() => (Math.round(this.t() * 60) / 60).toFixed(3));

  constructor() {
    // Browser only: afterNextRender never runs during server-side rendering.
    afterNextRender(() => {
      let last = performance.now();
      let raf = 0;
      const loop = (now: number) => {
        if (this.playing()) {
          this.t.update((t) => (t + ((now - last) / 1000) * this.speed()) % LENGTH);
        }
        last = now;
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);

      const resize = new ResizeObserver(([entry]) =>
        this.scale.set(entry.contentRect.width / STAGE_WIDTH),
      );
      resize.observe(this.frame().nativeElement);

      // Autoplay once the video is half visible, unless the visitor prefers reduced motion.
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const visible = new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting && !reduce) {
            this.playing.set(true);
            visible.disconnect();
          }
        },
        { threshold: 0.5 },
      );
      visible.observe(this.player().nativeElement);

      this.destroyRef.onDestroy(() => {
        cancelAnimationFrame(raf);
        resize.disconnect();
        visible.disconnect();
      });
    });
  }

  protected toggle(): void {
    this.playing.update((p) => !p);
  }

  protected seek(event: MouseEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    this.t.set(Math.min(LENGTH - 0.05, x * LENGTH));
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight') {
      this.t.update((t) => Math.min(LENGTH - 0.05, t + 5));
    } else if (event.key === 'ArrowLeft') {
      this.t.update((t) => Math.max(0, t - 5));
    } else if (event.key === ' ' || event.key === 'k') {
      event.preventDefault();
      this.toggle();
    }
  }

  protected cycleSpeed(): void {
    this.speed.update((s) => (s === 1 ? 1.5 : s === 1.5 ? 2 : 1));
  }

  protected goTo(at: number): void {
    this.t.set(at + 0.01);
    this.playing.set(true);
  }

  protected fullscreen(): void {
    const el = this.player().nativeElement;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  }

  protected chapterLeft(at: number): string {
    return `${((at / LENGTH) * 100).toFixed(2)}%`;
  }

  protected chapterTime(at: number): string {
    return fmt(at);
  }
}
