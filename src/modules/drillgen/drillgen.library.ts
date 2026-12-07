// DRILLGEN-11 (3 Dec 2026) · the football problem library, v1.
// Brief: tacticoach-frontend/docs/briefs/2026-12-03-ai-tactical-layer.md
//
// A coach thinks in match problems ("we can't play out against a press"), so
// the AI names the moment of the game and the problem FIRST, then designs a
// new practice for this coach's numbers. These entries are coaching knowledge
// [common practice: FA, FIFA Training Centre, UEFA coach education], not a
// list of fixed drills — the prompt keeps its creativity rule. To be reviewed
// by coaches (DRILLGEN-11 benchmark) before it grows.
//
// Each line: what players learn, what the team with the ball does, what the
// opponents do, typical practices (the family the engine draws), and how BOTH
// teams can win. Ids are internal; the coach never reads them.

export const MOMENTS = ['inPossession', 'outOfPossession', 'attackingTransition', 'defendingTransition', 'setPiece'] as const
export type Moment = (typeof MOMENTS)[number]

export interface Problem {
  id: string
  moment: Moment
  /** The problem in a coach's words (English; the AI writes the coach's language). */
  name: string
  learn: string
  practices: string
  /** How each team wins: the rule that makes the problem happen again and again. */
  aims: string
}

export const PROBLEMS: readonly Problem[] = [
  // In possession
  { id: 'keepBall', moment: 'inPossession', name: 'keeping the ball under pressure', learn: 'angles and distances of support, play away from pressure, scan before receiving', practices: 'rondo 4v1/4v2/5v2; possession 4v4+2', aims: 'the team on the ball scores a point for a number of passes or a split pass; defenders score by winning it (and swap in)' },
  { id: 'beat1v1', moment: 'inPossession', name: 'beating a defender 1v1', learn: 'attack the defender\'s front foot, change of speed and direction, finish or get past', practices: 'oneVone with a server to mini goals', aims: 'attacker scores in the mini goal or dribbles over the line; defender wins it and scores in the counter mini goal' },
  { id: 'combineFinish', moment: 'inPossession', name: 'combining to finish', learn: 'a wall pass, lay-off or run in behind, then a quick finish', practices: 'finishing with a server or a lay-off player', aims: 'attackers score; the keeper who saves plays out to a target or mini goal' },
  { id: 'buildVsPress', moment: 'inPossession', name: 'playing out against a high press', learn: 'create an extra player (keeper included), find the free player behind the first pressing line, play forward or switch', practices: 'smallSided 4+GK v 3 or 6v4+GK on a half pitch', aims: 'builders score by passing or dribbling into an end zone past the press; pressers who win it finish fast in the goal or mini goals' },
  { id: 'breakLowBlock', moment: 'inPossession', name: 'breaking down a low block', learn: 'width, quick switches, combinations and runs in behind to open a compact defence', practices: 'smallSided 6v4+GK in the final third with free wide channels', aims: 'attackers score in the goal (bonus after a pass from a wide channel); defenders who win it counter through gates on halfway' },
  { id: 'switchPlay', moment: 'inPossession', name: 'switching play', learn: 'move the opponents to one side, then attack the free side quickly', practices: 'possession 4v4+2 with a target zone on each side; smallSided with wide end zones', aims: 'a point for a switch into the far zone; the other team scores by winning it and reaching its own target' },
  { id: 'thirdMan', moment: 'inPossession', name: 'third-man combinations', learn: 'A plays B, C runs beyond, B sets to C — beat a pressing or marking player', practices: 'rondo with direction 4v2 to a target player; possession with targets at each end', aims: 'a goal counts after a lay-off to a third player; defenders score by winning it and passing to their own target' },
  { id: 'betweenLines', moment: 'inPossession', name: 'receiving between the lines', learn: 'find pockets between the opponents\' lines, open the body, receive and turn', practices: 'possession in three zones 4v4+3, the ball must go through the middle zone', aims: 'a point for a pass received and turned in the middle zone; defenders score by winning it and finding their own end player' },
  { id: 'widthDepth', moment: 'inPossession', name: 'creating width and depth', learn: 'stretch the opponents wide and long to open central space', practices: 'smallSided with wide channels and end zones', aims: 'attackers score in the end zone or goal (bonus after using a channel); defenders win it and counter to the other end' },
  { id: 'overlap', moment: 'inPossession', name: 'overlaps and underlaps', learn: 'make a 2v1 wide by a run round or inside the player on the ball, then cross or cut back', practices: 'finishing with a 2v1 wide then a finish; smallSided with wide channels', aims: 'attackers score from the cross or cut-back; the defender or keeper who wins it plays to a counter-target' },
  { id: 'wide1v1', moment: 'inPossession', name: 'winning 1v1s out wide', learn: 'isolate the full-back, attack the front foot, go past and deliver', practices: 'oneVone in a wide channel into a crossing zone; finishing with a wide 1v1 first', aims: 'attacker wins by crossing from the zone or scoring; defender wins by stopping it and dribbling over the line behind the attacker' },
  { id: 'overload', moment: 'inPossession', name: 'creating and using an overload', learn: 'draw a defender, then release the free player (3v2, 2v1)', practices: 'finishing 3v2 or 2v1 to goal; possession with jokers', aims: 'attackers score quickly before a recovering defender arrives; defenders win it and pass to a counter-target' },
  { id: 'finishPressure', moment: 'inPossession', name: 'finishing under pressure', learn: 'shoot early, pick a corner, first-time finishes with a defender closing', practices: 'finishing with a server and a recovering defender', aims: 'attackers score in the goal; the keeper or defender wins it and plays out to a target or mini goal' },
  // Out of possession
  { id: 'pressTogether', moment: 'outOfPossession', name: 'pressing together high', learn: 'press on a trigger (back pass, poor touch, pass out wide), the nearest presses, team-mates cover and close lanes', practices: 'smallSided 4v4+GKs or 6v6 where the defenders start high', aims: 'defenders score quickly after winning the ball high; attackers score by playing out into an end zone' },
  { id: 'midBlock', moment: 'outOfPossession', name: 'staying compact in a mid-block', learn: 'distances between players, shift across together, deny passes through the middle', practices: 'smallSided 6v6 in thirds or with a central gate', aims: 'attackers score by passing through a central gate or zone; defenders win it and counter to mini goals' },
  { id: 'protectBox', moment: 'outOfPossession', name: 'defending the box (low block)', learn: 'protect the middle, block shots and crosses, cover the second ball', practices: 'smallSided 6v4+GK in the final third', aims: 'attackers score in the goal; defenders win it and pass or dribble through gates on halfway' },
  { id: 'coverBalance', moment: 'outOfPossession', name: 'pressure, cover and balance', learn: 'first defender pressures, second covers behind, third balances across', practices: 'smallSided 3v3 or 4v4 to end lines or mini goals', aims: 'attackers dribble over the end line; defenders win it and score at the other end' },
  { id: 'defend1v1', moment: 'outOfPossession', name: 'defending 1v1', learn: 'close down fast, slow down, show the attacker one way, tackle at the right moment', practices: 'oneVone with a server to mini goals', aims: 'attacker scores in the mini goal; defender wins it and scores in the counter mini goal' },
  { id: 'defendCrosses', moment: 'outOfPossession', name: 'defending crosses', learn: 'body shape, the near post and the far post, attack the ball', practices: 'finishing with wide servers and defenders in the box', aims: 'attackers score from the cross; defenders clear past a line or into a target zone' },
  // Transitions
  { id: 'counterPress', moment: 'defendingTransition', name: 'counter-pressing after losing the ball', learn: 'react at once: press near the ball for about 5 s, close the lanes, or recover if the ball escapes', practices: 'smallSided or possession where the team that loses it must regain it quickly', aims: 'the team that lost it scores a bonus for winning it back within about 5 s; the team that won it scores by escaping to a target zone or goal' },
  { id: 'recoverShape', moment: 'defendingTransition', name: 'recovering after losing the ball', learn: 'sprint back goal-side, delay the ball, protect the middle', practices: 'smallSided with a late recovering defender; finishing 3v2 with a recovering defender', aims: 'attackers score before the recovering defenders get back; defenders win it and counter' },
  { id: 'counterAttack', moment: 'attackingTransition', name: 'counter-attacking after winning the ball', learn: 'first look forward, first pass forward, runners beyond, finish before the opponents recover', practices: 'smallSided where the regaining team attacks big space; finishing waves', aims: 'regaining team scores within a time limit; the other team recovers and wins it back' },
  { id: 'waves', moment: 'attackingTransition', name: 'attacking and recovering in waves', learn: 'attack an overload fast, then switch roles at once (3v2 one way, 2v1 back)', practices: 'smallSided or finishing waves with two goals', aims: 'attackers score in one goal; defenders who win it attack the other goal at once' },
  // Set pieces
  { id: 'cornerAttack', moment: 'setPiece', name: 'attacking corners', learn: 'runs to the near post, far post and edge of the box, timing of the delivery', practices: 'finishing with a corner taker and defenders', aims: 'attackers score from the delivery or second ball; defenders clear past a line' },
  { id: 'setPieceDefend', moment: 'setPiece', name: 'defending set pieces', learn: 'zones and markers, attack the ball, the second ball', practices: 'finishing with deliveries and attackers', aims: 'defenders clear and counter to a target; attackers score' },
]

export const PROBLEM_IDS: readonly [string, ...string[]] = ['other', ...PROBLEMS.map((p) => p.id)]

/** The library as it goes into the (cached) prompt: one compact line per problem. */
export function libraryText(): string {
  return MOMENTS.map((m) => {
    const lines = PROBLEMS.filter((p) => p.moment === m).map((p) => `- ${p.id}: ${p.name}. Learn: ${p.learn}. Practices: ${p.practices}. Both win: ${p.aims}.`)
    return `${m}:\n${lines.join('\n')}`
  }).join('\n')
}
