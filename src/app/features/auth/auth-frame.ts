import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { I18nService, TPipe } from '../../core/i18n/i18n.service';
import { Icon } from '../../shared/icon';

/**
 * The frame around login, OTP and PIN: a photo beside the form on a computer, above it on a phone.
 * Photos are in public/photos. Put the form between the tags.
 */
@Component({
  selector: 'app-auth-frame',
  imports: [Icon, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './auth-frame.html',
  styleUrl: './auth-frame.scss',
})
export class AuthFrame {
  /** File name in public/photos, without ".webp". */
  readonly photo = input.required<'login' | 'code' | 'pin'>();
  /** Short line on the photo (English; translated here). */
  readonly line = input.required<string>();
  /** Ticked points under the line, on a computer only. */
  readonly points = input<string[]>([]);

  protected readonly i18n = inject(I18nService);
  protected readonly helpLink = 'https://wa.me/919161495113?text=Hi%2C%20I%20need%20help%20with%20ClassKendra%20login';
}
