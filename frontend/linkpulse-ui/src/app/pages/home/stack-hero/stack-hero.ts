import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';

interface Layer {
  key: string;
  sub: string;
  value: string;
}

const LAYERS: Layer[] = [
  { key: 'DNS', sub: 'on trouve le serveur', value: '12 ms' },
  { key: 'TCP', sub: 'on frappe à la porte', value: '28 ms' },
  { key: 'TLS', sub: 'le cadenas est valide', value: '74 j · 41 ms' },
  { key: 'HTTP', sub: 'la page répond', value: '200 · 182 ms' },
];

const CAPTIONS = [
  'Fermé : votre site, vu de dehors',
  "DNS : on trouve l'adresse du serveur",
  'TCP et TLS : on entre, en sécurité',
  'HTTP : la page répond. Tout va bien.',
];

/**
 * The four layers of a check (DNS, TCP, TLS, HTTP) drawn as a 3D stack.
 * `progress` (0 → 1, driven by the page scroll) pulls the layers apart.
 * The layers light up one by one shortly after the page loads.
 */
@Component({
  selector: 'app-stack-hero',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stack-hero.html',
  styleUrl: './stack-hero.scss',
})
export class StackHeroComponent {
  readonly progress = input(0);
  readonly host = input('monsite.tn');

  private readonly destroyRef = inject(DestroyRef);
  private readonly lit = signal(0);

  protected readonly plates = computed(() => {
    const p = this.progress();
    return LAYERS.map((layer, i) => ({
      ...layer,
      lit: this.lit() > i,
      z: Math.round(i * 16 + p * i * 80),
    }));
  });

  protected readonly capZ = computed(() => Math.round(64 + this.progress() * 346));
  protected readonly stackTransform = computed(() => {
    const p = this.progress();
    return `translateY(${Math.round(60 + p * 90)}px) rotateX(${(60 - p * 8).toFixed(1)}deg) rotateZ(${(-42 + p * 14).toFixed(1)}deg)`;
  });
  protected readonly shadowScale = computed(() => (0.6 + this.progress() * 0.9).toFixed(2));
  protected readonly caption = computed(() => CAPTIONS[Math.min(3, Math.floor(this.progress() * 4))]);
  protected readonly particles = [
    [-90, 6, 2.6, 0], [-50, 4, 3.1, 0.7], [-20, 7, 2.3, 1.4], [10, 5, 2.9, 0.3],
    [40, 6, 2.5, 1.9], [70, 4, 3.3, 1.1], [100, 5, 2.7, 2.4], [-70, 5, 2.8, 2.9],
    [25, 4, 3.4, 3.3], [85, 6, 2.4, 0.9], [-35, 4, 3.0, 2.1], [55, 5, 2.6, 3.7],
  ].map(([x, size, duration, delay]) => ({ x, size, duration, delay }));

  constructor() {
    afterNextRender(() => {
      const timers = [1, 2, 3, 4].map((step) => setTimeout(() => this.lit.set(step), 450 + step * 550));
      this.destroyRef.onDestroy(() => timers.forEach(clearTimeout));
    });
  }
}
