/**
 * The address of each screen, so a reload (or a shared link) lands back where
 * the player was instead of on Home. There is still no router: `App` owns the
 * screen, and this only translates it to and from the URL's hash.
 *
 * The hash rather than a path, so no server (Vite, the production static
 * server, nginx) has to know about client routes.
 *
 * Only what can be rebuilt from the address gets one: a catalog score (by id),
 * and every screen whose settings are stored on the device. A generated
 * exercise re-rolls on every start and a one-off upload is not stored
 * anywhere, so both point at the screen they were started from.
 */

export type RoutedScreen =
  | 'home'
  | 'exercise-setup'
  | 'score-library'
  | 'stats'
  | 'reading-quiz'
  | 'sequence-quiz'
  | 'chord-quiz'
  | 'interval-quiz'
  | 'rhythm-quiz'

export type AppRoute = { screen: RoutedScreen } | { screen: 'score'; scoreId: string }

const QUIZ_PATHS: Record<Exclude<RoutedScreen, 'home' | 'exercise-setup' | 'score-library' | 'stats'>, string> = {
  'reading-quiz': 'reading',
  'sequence-quiz': 'sequence',
  'chord-quiz': 'chords',
  'interval-quiz': 'intervals',
  'rhythm-quiz': 'rhythm',
}

/** The hash for a route, `#/...`, or the empty string for Home. */
export function routeHash(route: AppRoute): string {
  switch (route.screen) {
    case 'home':
      return ''
    case 'score':
      return `#/scores/${encodeURIComponent(route.scoreId)}`
    case 'score-library':
      return '#/scores'
    case 'exercise-setup':
      return '#/exercises'
    case 'stats':
      return '#/stats'
    default:
      return `#/exercises/${QUIZ_PATHS[route.screen]}`
  }
}

/** The route a hash names; anything unknown is Home. */
export function parseRouteHash(hash: string): AppRoute {
  const parts = hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter((part) => part !== '')
  const [first, second] = parts
  if (first === 'scores') {
    if (second) {
      try {
        return { screen: 'score', scoreId: decodeURIComponent(second) }
      } catch {
        return { screen: 'score-library' }
      }
    }
    return { screen: 'score-library' }
  }
  if (first === 'stats' && !second) {
    return { screen: 'stats' }
  }
  if (first === 'exercises') {
    if (!second) {
      return { screen: 'exercise-setup' }
    }
    const quiz = (Object.keys(QUIZ_PATHS) as (keyof typeof QUIZ_PATHS)[]).find((key) => QUIZ_PATHS[key] === second)
    return { screen: quiz ?? 'exercise-setup' }
  }
  return { screen: 'home' }
}
