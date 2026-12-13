import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { AmbientBgComponent } from '../../shared/ambient-bg/ambient-bg';
import { SidebarComponent } from '../sidebar/sidebar';

@Component({
  selector: 'app-demo-layout',
  imports: [RouterLink, RouterOutlet, SidebarComponent, AmbientBgComponent],
  templateUrl: './demo-layout.html',
  styleUrl: './demo-layout.scss',
})
export class DemoLayoutComponent {}
