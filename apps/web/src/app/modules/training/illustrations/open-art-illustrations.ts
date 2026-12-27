import type { ExerciseIllustrationEntry } from './illustration-map';

/** Commit do repositório do Open Exercise Art de onde os arquivos foram obtidos (o mesmo do NOTICE). */
export const OPEN_ART_COMMIT = '0f11ea4680746970e58b83448cdcdb64e4fc2793';

/** Prefixo dos arquivos do Open Exercise Art (separa os nomes dos do Everkinetic na pasta pública). */
export const OPEN_ART_PREFIX = 'oea-';

/** Figura do Open Exercise Art: `slug` é o do repositório de origem; sai uma pose só. */
function openArt(title: string, slug: string): ExerciseIllustrationEntry {
  return {
    title,
    frames: [`${OPEN_ART_PREFIX}${slug}.webp`],
    sourceUrl: `https://github.com/AlexMollard/Open-Exercise-Art/blob/${OPEN_ART_COMMIT}/svg/${slug}.svg`,
    source: 'open-exercise-art',
  };
}

/** Ilustrações do Open Exercise Art, por `slug` do catálogo. */
export const OPEN_ART_ILLUSTRATIONS: Readonly<Record<string, ExerciseIllustrationEntry>> = {
  // Open Exercise Art: uma pose só por figura.
  'abdominal-com-rolo': openArt('Ab Wheel Rollout', 'ab-wheel-rollout'),
  'passada-com-barra': openArt('Barbell Lunge', 'barbell-lunge'),
  'passada-com-peso-do-corpo': openArt('Forward Lunge', 'forward-lunge'),
  'abdominal-infra-no-chao': openArt('Reverse Crunch', 'reverse-crunch'),
  'dead-bug-inseto-morto': openArt('Dead Bug', 'dead-bug'),
  'lenhador-na-polia': openArt('Woodchop', 'woodchop'),
  'pallof-na-polia': openArt('Pallof Press', 'pallof-press'),
  prancha: openArt('Plank', 'plank'),
  'calf-press-na-maquina': openArt('Leg Press Calf Raise', 'leg-press-calf-raise'),
  'flexao-de-bracos-com-maos-elevadas': openArt('Incline Push-up', 'incline-push-up'),
  'flexao-de-bracos-pegada-aberta': openArt('Wide Push-up', 'wide-push-up'),
  'rosca-de-punho-com-barra': openArt('Wrist Curl', 'wrist-curl'),
  'rosca-de-punho-inversa-com-halteres': openArt('Wrist Extension', 'wrist-extension'),
  'coice-de-gluteo-no-solo': openArt('Donkey Kick', 'donkey-kick'),
  'elevacao-pelvica-com-barra': openArt('Hip Thrust', 'hip-thrust'),
  'ponte-de-gluteos-com-barra': openArt('Barbell Glute Bridge', 'barbell-glute-bridge'),
  'ponte-de-gluteos-unilateral': openArt('Single-Leg Glute Bridge', 'single-leg-glute-bridge'),
  'pull-through-na-polia': openArt('Cable Pull-Through', 'cable-pull-through'),
  'hiperextensao-reversa-na-maquina': openArt('Reverse Hyperextension', 'reverse-hyperextension'),
  'levantamento-terra-sumo-com-barra': openArt('Sumo Deadlift', 'sumo-deadlift'),
  'barra-fixa-com-peso': openArt('Weighted Pull-up', 'weighted-pull-up'),
  'puxada-fechada-na-polia': openArt('Close-Grip Lat Pulldown', 'close-grip-lat-pulldown'),
  'levantamento-terra-no-rack': openArt('Rack Pull', 'rack-pull'),
  'remada-apoiada-no-banco-inclinado-com-halteres': openArt(
    'Chest-Supported Row',
    'chest-supported-row',
  ),
  'remada-curvada-com-halteres': openArt('Dumbbell Bent-Over Row', 'dumbbell-bent-over-row'),
  'remada-curvada-no-smith': openArt('Smith Machine Row', 'smith-machine-row'),
  'remada-invertida-com-fitas': openArt('Ring Row', 'ring-row'),
  'afundo-no-smith': openArt('Smith Machine Split Squat', 'smith-machine-split-squat'),
  'agachamento-livre-com-peso-do-corpo': openArt('Bodyweight Squat', 'bodyweight-squat'),
  'agachamento-profundo-com-barra': openArt('Back Squat', 'back-squat'),
  'crucifixo-inverso-com-halteres': openArt('Reverse Fly', 'reverse-fly'),
  'crucifixo-inverso-na-maquina': openArt('Reverse Pec Deck', 'reverse-pec-deck'),
  'desenvolvimento-militar-em-pe-com-barra': openArt('Overhead Press', 'overhead-press'),
  'desenvolvimento-no-smith': openArt(
    'Smith Machine Overhead Press',
    'smith-machine-overhead-press',
  ),
  'elevacao-frontal-com-anilha': openArt('Plate Front Raise', 'plate-front-raise'),
  'elevacao-lateral-unilateral-na-polia-baixa': openArt(
    'Cable Lateral Raise',
    'cable-lateral-raise',
  ),
  'face-pull-na-polia': openArt('Face Pull', 'face-pull'),
  'rotacao-externa-com-halter': openArt('Dumbbell External Rotation', 'dumbbell-external-rotation'),
  'elevacao-escapular-na-barra-fixa': openArt('Scapular Pull', 'scapular-pull'),
  'triceps-frances-na-polia-com-corda': openArt(
    'Overhead Cable Extension',
    'overhead-cable-extension',
  ),
  'agachamento-bulgaro-com-halteres': openArt('Bulgarian Split Squat', 'bulgarian-split-squat'),
  'agachamento-goblet': openArt('Goblet Squat', 'goblet-squat'),
  'coice-de-gluteo-na-maquina': openArt('Machine Glute Kickback', 'machine-glute-kickback'),
  'abducao-de-quadril-na-polia': openArt(
    'Cable Standing Hip Abduction',
    'cable-standing-hip-abduction',
  ),
  'stiff-unilateral-com-halter': openArt(
    'Single-Leg Romanian Deadlift',
    'single-leg-romanian-deadlift',
  ),
  'afundo-lateral': openArt('Lateral Lunge', 'lateral-lunge'),
  'panturrilha-unilateral-no-degrau': openArt('Single-Leg Calf Raise', 'single-leg-calf-raise'),
  'terra-com-barra-hexagonal': openArt('Trap Bar Deadlift', 'trap-bar-deadlift'),
  'flexao-nordica': openArt('Nordic Curl', 'nordic-curl'),
  'agachamento-na-parede': openArt('Wall Sit', 'wall-sit'),
  'puxada-assistida-graviton': openArt('Assisted Pull-up', 'assisted-pull-up'),
  'flexao-com-apoio-nos-joelhos': openArt('Knee Push-up', 'knee-push-up'),
  'flexao-pike': openArt('Pike Push-up', 'pike-push-up'),
  'elevacao-de-pernas-na-barra-fixa': openArt('Hanging Leg Raise', 'hanging-leg-raise'),
  'escalador-mountain-climber': openArt('Mountain Climber', 'mountain-climber'),
  'bird-dog': openArt('Bird Dog', 'bird-dog'),
  'balanco-com-kettlebell-swing': openArt('Kettlebell Swing', 'kettlebell-swing'),
  'pull-apart-com-elastico': openArt('Band Pull-Apart', 'band-pull-apart'),
  'remada-sentada-com-elastico': openArt('Banded Row', 'banded-row'),
  'agachamento-com-elastico': openArt('Banded Squat', 'banded-squat'),
  'monster-walk-com-mini-band': openArt('Banded Monster Walk', 'banded-monster-walk'),
  'clamshell-com-elastico': openArt('Banded Clamshell', 'banded-clamshell'),
  burpee: openArt('Burpee', 'burpee'),
  polichinelo: openArt('Jumping Jack', 'jumping-jack'),
  'agachamento-com-salto': openArt('Jump Squat', 'jump-squat'),
  'pular-corda': openArt('Skipping', 'skipping'),
  esteira: openArt('Treadmill Incline Walk', 'treadmill-incline-walk'),
  'bicicleta-ergometrica': openArt('Cycling', 'cycling'),
  'eliptico-transport': openArt('Elliptical', 'elliptical'),
  'remo-ergometrico': openArt('Rowing', 'rowing'),
  // Mais figuras do mesmo acervo, pelo mesmo critério (mesmo movimento e mesmo equipamento).
  'elevacao-de-joelhos-nas-paralelas': openArt(
    "Captain's Chair Knee Raise",
    'captain-s-chair-knee-raise',
  ),
  'encolhimento-de-pernas-no-banco': openArt('Seated Knee Tuck', 'seated-knee-tuck'),
  'desenvolvimento-sentado-com-halteres': openArt(
    'Dumbbell Shoulder Press',
    'dumbbell-shoulder-press',
  ),
  'remada-na-maquina-articulada': openArt('Machine Row', 'machine-row'),
};
