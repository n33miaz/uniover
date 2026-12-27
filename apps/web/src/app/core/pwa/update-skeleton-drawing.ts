import { BootVariant } from './boot-variant';

/** Variações da mesma casca usam o desenho de base correspondente; o atributo conserva a rota exata para CSS e testes. */
export function drawingFor(variant: BootVariant) {
  if (variant.startsWith('training-')) return 'training';
  if (
    variant.startsWith('settings-') ||
    variant.startsWith('pc-') ||
    variant.startsWith('shopping') ||
    variant === 'videos'
  ) {
    return 'detail';
  }
  if (variant.startsWith('auth-') || variant === 'invite-shopping' || variant === 'devices-connect')
    return 'plain';
  return variant;
}
