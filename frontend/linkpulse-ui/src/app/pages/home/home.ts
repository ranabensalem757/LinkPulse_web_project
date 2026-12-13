import {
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
import { AppRevealDirective } from '../../core/directives/app-reveal.directive';
import { DemoVideoComponent } from '../../shared/demo-video/demo-video';
import { LoadingStateComponent } from '../../shared/loading-state/loading-state';
import { StackHeroComponent } from './stack-hero/stack-hero';

@Component({
  selector: 'app-home',
  imports: [
    RouterLink,
    AppRevealDirective,
    LoadingStateComponent,
    StackHeroComponent,
    DemoVideoComponent,
  ],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class HomeComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly hero = viewChild.required<ElementRef<HTMLElement>>('hero');

  /** 0 at the top of the hero, 1 once it has been scrolled through. */
  protected readonly heroProgress = signal(0);
  protected readonly hintOpacity = computed(() => Math.max(0, 1 - this.heroProgress() * 3));

  protected readonly keyFigures = [
    { value: 'Continu', label: 'Supervision des disponibilités' },
    { value: 'Clair', label: 'Diagnostic sans jargon' },
    { value: 'Auditable', label: 'Historique horodaté' },
  ];

  protected readonly features = [
    {
      title: 'Surveillance continue',
      text: 'Sondes régionales qui contrôlent vos sites en continu et relèvent les micro-coupures réelles, pas seulement une page d’accueil.',
      link: 'Réseau distribué',
    },
    {
      title: 'Alertes sans jargon',
      text: 'Les codes HTTP, délais et erreurs DNS sont traduits en phrases claires. Toute l’équipe comprend ce qui se passe.',
      link: 'Graphiques clairs',
    },
    {
      title: 'Historique & preuves',
      text: 'Chaque contrôle est horodaté. Le journal garde la trace, la sonde et le code pour expliquer un incident.',
      link: 'Audit exploitable',
    },
    {
      title: 'Espace sécurisé',
      text: 'Connexion personnelle, chiffrement des échanges et séparation stricte : chacun ne voit que ses propres sites.',
      link: 'Zone isolée',
    },
  ];

  protected readonly steps = [
    {
      number: '01',
      title: 'Créez un compte',
      text: 'Ouvrez votre espace en quelques minutes et accédez à la console de supervision.',
    },
    {
      number: '02',
      title: 'Ajoutez votre URL',
      text: 'Collez l’adresse de votre site ou de votre point de terminaison. Aucun agent à installer.',
    },
    {
      number: '03',
      title: 'Suivez la santé de vos services',
      text: 'Les sondes prennent le relais. Une alerte n’apparaît que lorsqu’un problème est confirmé.',
    },
  ];

  constructor() {
    // Browser only: the hero opens as the page scrolls (see home.scss, .hero).
    afterNextRender(() => {
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const wide = matchMedia('(min-width: 981px)');
      let frame = 0;

      const update = () => {
        frame = 0;
        if (reduce || !wide.matches) {
          this.heroProgress.set(1);
          return;
        }
        const rect = this.hero().nativeElement.getBoundingClientRect();
        const range = rect.height - window.innerHeight;
        const p = range > 0 ? Math.min(1, Math.max(0, -rect.top / range)) : 1;
        this.heroProgress.set(Math.round(p * 500) / 500);
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(update);
      };

      update();
      window.addEventListener('scroll', schedule, { passive: true });
      window.addEventListener('resize', schedule, { passive: true });
      this.destroyRef.onDestroy(() => {
        cancelAnimationFrame(frame);
        window.removeEventListener('scroll', schedule);
        window.removeEventListener('resize', schedule);
      });
    });
  }
}
