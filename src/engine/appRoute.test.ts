import { describe, expect, it } from 'vitest'
import { parseRouteHash, routeHash, type AppRoute } from './appRoute'

describe('app routes', () => {
  it('round-trips every route through its hash', () => {
    const routes: AppRoute[] = [
      { screen: 'home' },
      { screen: 'exercise-setup' },
      { screen: 'score-library' },
      { screen: 'stats' },
      { screen: 'reading-quiz' },
      { screen: 'sequence-quiz' },
      { screen: 'chord-quiz' },
      { screen: 'interval-quiz' },
      { screen: 'rhythm-quiz' },
      { screen: 'score', scoreId: '2a1c4f6e-0000-4000-8000-000000000000' },
    ]
    for (const route of routes) {
      expect(parseRouteHash(routeHash(route))).toEqual(route)
    }
  })

  it('gives a score its own address', () => {
    expect(routeHash({ screen: 'score', scoreId: 'abc' })).toBe('#/scores/abc')
  })

  it('reads anything unknown or malformed as the nearest screen it can', () => {
    expect(parseRouteHash('')).toEqual({ screen: 'home' })
    expect(parseRouteHash('#/nowhere')).toEqual({ screen: 'home' })
    expect(parseRouteHash('#/exercises/nothing')).toEqual({ screen: 'exercise-setup' })
    expect(parseRouteHash('#/scores/%E0%A4%A')).toEqual({ screen: 'score-library' })
    expect(parseRouteHash('#/scores/')).toEqual({ screen: 'score-library' })
  })
})
