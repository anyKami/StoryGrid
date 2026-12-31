import { autoBetweenChapters, autoInChapter, coopSlot, coopTrigger } from './coop-model.js';
import { adultEnabled, check, GENRES } from './types.js';

// Only committed ranks and affinity can be used before the next generation.
export function openingCandidates(snapshot, settings) {
  const { board, coop, cooldownIds } = snapshot;
  if (board?.status === 'active' ? !autoInChapter(settings, board) : !autoBetweenChapters(settings)) return [];
  return coop.pendingQueue.filter(id => !cooldownIds?.includes(id)).map(id => coop.characters[id]);
}

export function canOpenHere(board) {
  return !board || (board.status === 'active' && !board.sideStory && !board.standaloneCoop &&
    board.nodes[board.currentNodeId].coop?.status !== 'active');
}

export function openingOptions(snapshot, settings) {
  const board = snapshot.lastMainGenre ?? snapshot.board;
  const chapter = board && !board.sideStory ? board : null;
  const adultMode = chapter?.status !== 'active' && settings.adultMode === 'off'
    ? 'off' : chapter?.adultMode ?? settings.adultMode;
  const preferred = chapter ? chapter.genre ?? 'adventure' : settings.genre;
  const fallback = (!chapter && GENRES[preferred]?.sideStoryDefault) ||
    (GENRES[preferred]?.adult && !adultEnabled(adultMode));
  const genre = fallback ? 'romance' : preferred;
  const genreRule = genre === 'custom' ? (chapter ? chapter.genreRule : settings.customGenreRule) : undefined;
  return { genre, genreRule, adultMode, turns: settings.coopTurns };
}

export function plannedEvent(character, plan, options, id) {
  const { genre, genreRule, adultMode, turns } = options;
  check(plan?.beatPlan?.length === turns, '羁绊企划轮数不符');
  const targetRank = character.pendingTargetRank;
  const slot = coopSlot(character, { ...plan, id, characterId: character.id, targetRank,
    requiresRelationship: targetRank === character.rankPlan - 1 });
  return { slot, genre, genreRule, adultMode, sideStory: false };
}

export function scheduledEvent(snapshot, settings) {
  const event = snapshot.scheduledCoop;
  return coopTrigger(settings) === 'manual' && event && snapshot.coop.pendingQueue.includes(event.slot.characterId)
    ? event : null;
}

export function retainedEvent(snapshot, settings, id) {
  const plan = snapshot.manualPlans?.get(id);
  if (!plan || coopTrigger(settings) !== 'manual' || !snapshot.coop.pendingQueue.includes(id) ||
      (snapshot.board?.status === 'active' && snapshot.board.sideStory)) return;
  const { turns, genre, genreRule, adultMode } = openingOptions(snapshot, settings);
  if (plan.slot.targetRank === snapshot.coop.characters[id].pendingTargetRank && plan.slot.totalTurns === turns &&
      plan.genre === genre && plan.genreRule === genreRule && plan.adultMode === adultMode) return plan;
}

// A proposed opening is not a played turn until that swipe's prose confirms it.
export function playedOpening(opening, coop, opened) {
  const slot = opening?.slot;
  if (opened !== true || !slot || !coop.pendingQueue.includes(slot.characterId) ||
      coop.characters[slot.characterId]?.pendingTargetRank !== slot.targetRank) return;
  return { ...opening, performed: true };
}
