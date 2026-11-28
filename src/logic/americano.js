// ── Americano Logic ──────────────────────────────────────────
import { shuffle, pk } from "./utils";

// ── Penalty weights ───────────────────────────────────────────
// REST_IMBALANCE is enforced at sitting-out selection (selectSittingOut),
// NOT inside scoredSplit — applying it twice would double-count rest pressure.
export const PENALTY = {
  PARTNER_REPEAT: 1000,
  ADVANCED_PAIR: 5000,
  COURT_REPEAT: 500,
  REST_IMBALANCE: 2000,
  MATCH_IMBALANCE: 400,
  OPPONENT_REPEAT: 300,
};

// ── Relaxation thresholds ─────────────────────────────────────
// Index 0 = strict, index 1 = relax court repeat,
// index 2 = relax partner repeat, attempt 3 uses Infinity (always accept).
export const RELAX_THRESHOLDS = [2000, 6000, 15000];

// Candidatos de agrupamiento por ronda. Con 20 la tasa de torneos con parejas repetidas
// era ~39% (20 jugadores, nivel mixto, 5 rondas); con 80 y el scoring por mejor split baja a ~0%.
const GROUPING_CANDIDATES = 80;

// Peso de PARTNER_REPEAT en los intentos estrictos (0 y 1) de precomputeAllRounds.
// Con el valor base (1000) una repetición costaba menos que la suma de desbalance de nivel,
// rivales y canchas repetidas, y el algoritmo la elegía teniendo un split limpio disponible.
// No se toca PENALTY.PARTNER_REPEAT porque bestSplit lo usa como divisor.
const STRICT_PARTNER_REPEAT = 3000;

// ── scoredSplit ───────────────────────────────────────────────
// Evaluates the 3 possible pair-splits for a group of 4 players and
// returns the split with the lowest penalty score given current state and weights.
// REST_IMBALANCE is NOT in this formula — enforced at selectSittingOut, not here.
function scoredSplit(group, courtIndex, state, weights) {
  const { ph, courtHistory, oh = {} } = state;

  const opts = [
    [[group[0], group[1]], [group[2], group[3]]],
    [[group[0], group[2]], [group[1], group[3]]],
    [[group[0], group[3]], [group[1], group[2]]],
  ];

  let best = null;
  let bestScore = Infinity;

  opts.forEach(([pA, pB]) => {
    let score = 0;

    // Partner repeat penalty
    score += (ph[pk(pA[0].id, pA[1].id)] || 0) * (weights.PARTNER_REPEAT ?? PENALTY.PARTNER_REPEAT);
    score += (ph[pk(pB[0].id, pB[1].id)] || 0) * (weights.PARTNER_REPEAT ?? PENALTY.PARTNER_REPEAT);

    // Advanced+Advanced pair penalty
    // Skipped when ADVANCED_PAIR weight is 0 (unsatisfiable constraint or attempt 3)
    const apWeight = weights.ADVANCED_PAIR ?? PENALTY.ADVANCED_PAIR;
    if (apWeight > 0) {
      if (highLevelClash(pA)) score += apWeight;
      if (highLevelClash(pB)) score += apWeight;
    }

    // Court repeat penalty (for all 4 players on this court)
    // Court keys use format "${id}_c${courtIndex}" — safe because player IDs are integers 0..N
    // and no integer formatted as string contains "_c".
    const crWeight = weights.COURT_REPEAT ?? PENALTY.COURT_REPEAT;
    [...pA, ...pB].forEach((p) => {
      score += (courtHistory[`${p.id}_c${courtIndex}`] || 0) * crWeight;
    });

    // Team level-balance penalty — prefers splits where both teams have equal total level.
    // Distinguishes AM vs AM (balance=0) from AA vs MM (balance=2) when ADVANCED_PAIR
    // gives equal scores for both (e.g. when all players are level>=3).
    score += matchBalance(pA, pB) * (weights.MATCH_IMBALANCE ?? PENALTY.MATCH_IMBALANCE);

    // Opponent repeat penalty — softly diversifies who faces whom across rounds.
    // Applied per cross-team pair so accumulated history nudges the algorithm
    // toward new opponent combinations without breaking team balance.
    const orWeight = weights.OPPONENT_REPEAT ?? PENALTY.OPPONENT_REPEAT;
    pA.forEach((a) => pB.forEach((b) => {
      score += (oh[pk(a.id, b.id)] || 0) * orWeight;
    }));

    if (score < bestScore) {
      bestScore = score;
      best = [pA, pB];
    }
  });

  return { pairs: best, score: bestScore };
}

// ── selectSittingOut ──────────────────────────────────────────
// Selects which players sit out each round.
// Sort priority:
//   1. Fewest total rests (soh) — primary fairness criterion
//   2. Longest consecutive rounds played without rest (streak desc) — tie-break
//   3. Random — eliminates ID-order bias when streak also ties
function selectSittingOut(entities, courts, soh, streak = {}) {
  const activeCourts = Math.min(courts, Math.floor(entities.length / 4));
  const cnt = entities.length - activeCourts * 4;

  if (cnt <= 0) return { active: entities, sittingOut: [] };

  const pool = shuffle([...entities])
    .map((p) => ({ ...p, _soh: soh[p.id] || 0, _streak: streak[p.id] || 0 }))
    .sort((a, b) =>
      a._soh !== b._soh ? a._soh - b._soh : b._streak - a._streak
    );

  const sittingOutIds = new Set(pool.slice(0, cnt).map((p) => p.id));
  return {
    sittingOut: entities.filter((p) => sittingOutIds.has(p.id)),
    active: entities.filter((p) => !sittingOutIds.has(p.id)),
  };
}

// ── levelSortedWithShuffle ────────────────────────────────────
// Groups active players by level descending, shuffles within each level group,
// then concatenates — gives the penalty engine variety while keeping level separation.
function levelSortedWithShuffle(active) {
  const byLevel = {};
  active.forEach((p) => {
    const l = p.level || 0;
    if (!byLevel[l]) byLevel[l] = [];
    byLevel[l].push(p);
  });

  const levels = Object.keys(byLevel).map(Number).sort((a, b) => b - a);
  return levels.flatMap((l) => shuffle(byLevel[l]));
}

// ── optimalCourtsAssignment ───────────────────────────────────
// Assigns groups to physical courts to minimise total court-repetition cost.
// Tries all n! permutations (n ≤ 5 courts → max 120 iterations).
// Uses shuffle for random tie-breaking when history is empty (round 1).
export function optimalCourtsAssignment(groups, courtHistory) {
  const n = groups.length;
  if (n <= 1) return [...groups];
  if (n > 5) return shuffle([...groups]);

  const base = shuffle([...groups]);

  function permCost(perm) {
    return perm.reduce((total, groupIdx, courtIdx) =>
      total + base[groupIdx].reduce((s, p) =>
        s + (courtHistory[`${p.id}_c${courtIdx}`] || 0), 0), 0);
  }

  function allPerms(arr) {
    if (arr.length <= 1) return [arr];
    return arr.flatMap((v, i) =>
      allPerms(arr.filter((_, j) => j !== i)).map(perm => [v, ...perm]));
  }

  const indices = Array.from({ length: n }, (_, i) => i);
  let bestPerm = indices;
  let bestCost = Infinity;

  for (const perm of allPerms(indices)) {
    const c = permCost(perm);
    if (c < bestCost) { bestCost = c; bestPerm = perm; }
  }

  return bestPerm.map(i => base[i]);
}

// Returns { rounds: Array<{courts, sittingOut}>, warnings: Array<{round, constraint, message}> }
export function precomputeAllRounds(entities, config) {
  const { courts, mode = "individual", maxRounds } = config;
  const isPairs = mode === "pairs";

  // Pairs mode: sin pre-cálculo nivel-aware; retornar null para que el caller lo omita
  if (isPairs) return { rounds: null, warnings: [] };

  const totalRounds = classicTotalRounds(entities.length, maxRounds);
  const activeCourts = Math.min(courts, Math.floor(entities.length / 4));

  // ALGO-05: Pre-comprobación de restricción imposible (D-12)
  // Cuando advancedCount >= 2 * activeCourts, la restricción ADVANCED_PAIR es matemáticamente
  // insatisfactible — excluir la penalización para todas las rondas y no emitir 'advanced_pair' warnings.
  const advancedCount = entities.filter((p) => (p.level || 0) >= 3).length;
  // > (strict) — only disable the penalty when M+M partners are mathematically unavoidable
  // (more than 2 M players per court on average). With exactly 2*activeCourts M's,
  // consecutive grouping puts 2 M's per court and scoredSplit can still pair them as opponents.
  const advancedPairingAllowed = advancedCount > 2 * activeCourts;

  // Estado mutable compartido entre rondas (objetos planos — D-02)
  const ph = {};            // historial de parejas: { "0_1": 2, ... }
  const oh = {};            // historial de rivales: { "0_1": 3, ... }
  const courtHistory = {};  // historial de canchas: { "3_c0": 1, ... }
  const soh = {};           // historial de descanso: { 5: 1, ... }
  const streak = {};        // rondas consecutivas jugadas sin descanso: { 5: 3, ... }

  const rounds = [];
  const warnings = [];

  // Configuraciones de relajación — 4 intentos con pesos progresivamente más permisivos
  // Si advancedPairingAllowed=true, ADVANCED_PAIR se anula en todos los niveles (D-12)
  const RELAX_CONFIGS = [
    {
      weights: advancedPairingAllowed
        ? { ...PENALTY, PARTNER_REPEAT: STRICT_PARTNER_REPEAT, ADVANCED_PAIR: 0 }
        : { ...PENALTY, PARTNER_REPEAT: STRICT_PARTNER_REPEAT },
      threshold: RELAX_THRESHOLDS[0], // 2000 — estricto
    },
    {
      weights: advancedPairingAllowed
        ? { ...PENALTY, PARTNER_REPEAT: STRICT_PARTNER_REPEAT, COURT_REPEAT: 0, ADVANCED_PAIR: 0 }
        : { ...PENALTY, PARTNER_REPEAT: STRICT_PARTNER_REPEAT, COURT_REPEAT: 0 },
      threshold: RELAX_THRESHOLDS[1], // 6000 — relajar repetición de cancha
    },
    {
      weights: advancedPairingAllowed
        ? { ...PENALTY, COURT_REPEAT: 0, PARTNER_REPEAT: 100, ADVANCED_PAIR: 0 }
        : { ...PENALTY, COURT_REPEAT: 0, PARTNER_REPEAT: 100 },
      threshold: RELAX_THRESHOLDS[2], // 15000 — relajar repetición de pareja
    },
    {
      weights: { ...PENALTY, COURT_REPEAT: 0, PARTNER_REPEAT: 100, ADVANCED_PAIR: 0 },
      threshold: Infinity, // intento 3: aceptar siempre
    },
  ];

  // Actualiza el historial (parejas, rivales, pistas, descansos) con una ronda ya decidida
  function recordRound(cs, sittingOut, active) {
    // Actualizar courtHistory con claves "${id}_c${courtIndex}"
    // Seguro porque los IDs son enteros 0..N y ningún entero formateado como string contiene "_c"
    cs.forEach((court, ci) => {
      const kA = pk(court.pairA[0].id, court.pairA[1].id);
      const kB = pk(court.pairB[0].id, court.pairB[1].id);
      ph[kA] = (ph[kA] || 0) + 1;
      ph[kB] = (ph[kB] || 0) + 1;

      court.pairA.forEach((a) => court.pairB.forEach((b) => {
        const k = pk(a.id, b.id);
        oh[k] = (oh[k] || 0) + 1;
      }));

      [...court.pairA, ...court.pairB].forEach((p) => {
        const key = `${p.id}_c${ci}`;
        courtHistory[key] = (courtHistory[key] || 0) + 1;
      });
    });

    sittingOut.forEach((p) => {
      soh[p.id] = (soh[p.id] || 0) + 1;
      streak[p.id] = 0;
    });
    active.forEach((p) => {
      streak[p.id] = (streak[p.id] || 0) + 1;
    });
  }

  for (let r = 0; r < totalRounds; r++) {
    // Ronda fija (armado manual): se respeta tal cual y solo alimenta el historial de las demás
    const fixed = config.fixedRounds?.[r];
    if (fixed) {
      const used = new Set(fixed.courts.flatMap((c) => [...c.pairA, ...c.pairB]).map((p) => p.id));
      const fixedActive = entities.filter((p) => used.has(p.id));
      const fixedSitting = entities.filter((p) => !used.has(p.id));
      rounds.push({ courts: fixed.courts, sittingOut: fixedSitting });
      recordRound(fixed.courts, fixedSitting, fixedActive);
      continue;
    }
    // Variables locales al loop de ronda (D-08 — las banderas de relajación no se filtran entre rondas)
    const { active, sittingOut } = selectSittingOut(entities, courts, soh, streak);

    const cs = [];
    const constraintsRelaxed = new Set();
    let maxAttemptUsed = 0;

    // Probar GROUPING_CANDIDATES shuffles y elegir el agrupamiento cuyos grupos tengan el mejor
    // split posible (menor costo de scoredSplit con los pesos estrictos). Evaluar el split real
    // evita armar grupos donde toda división aceptable repite pareja. El historial de canchas
    // se omite acá: la cancha física se asigna después en optimalCourtsAssignment.
    let bestGroups = [];
    let bestGroupScore = Infinity;
    for (let attempt = 0; attempt < GROUPING_CANDIDATES; attempt++) {
      const sorted = levelSortedWithShuffle(active);
      const topH = sorted.slice(0, activeCourts * 2);
      const botH = sorted.slice(activeCourts * 2);
      const candidate = [];
      for (let c = 0; c < activeCourts; c++) {
        candidate.push([topH[c * 2], topH[c * 2 + 1], botH[c * 2], botH[c * 2 + 1]]);
      }
      let score = 0;
      candidate.forEach((group) => {
        score += scoredSplit(group, 0, { ph, oh, courtHistory: {} }, RELAX_CONFIGS[0].weights).score;
      });
      if (score < bestGroupScore) {
        bestGroupScore = score;
        bestGroups = candidate;
      }
      if (score === 0) break;
    }
    const shuffledGroups = optimalCourtsAssignment(bestGroups, courtHistory);

    for (let c = 0; c < activeCourts; c++) {
      const group = shuffledGroups[c];

      let accepted = null;
      let attemptUsed = 0;

      for (let attempt = 0; attempt < RELAX_CONFIGS.length; attempt++) {
        const { weights, threshold } = RELAX_CONFIGS[attempt];
        const { pairs, score } = scoredSplit(group, c, { ph, oh, courtHistory }, weights);

        if (score <= threshold || attempt === RELAX_CONFIGS.length - 1) {
          accepted = pairs;
          attemptUsed = attempt;
          break;
        }
      }

      if (attemptUsed > maxAttemptUsed) maxAttemptUsed = attemptUsed;

      // Registrar qué restricciones se relajaron en esta cancha
      if (attemptUsed >= 1) constraintsRelaxed.add("court_repeat");
      if (attemptUsed >= 2) constraintsRelaxed.add("partner_repeat");
      if (attemptUsed >= 3 && !advancedPairingAllowed) constraintsRelaxed.add("advanced_pair");

      const [pA, pB] = accepted;
      cs.push({ pairA: pA, pairB: pB, scoreA: "", scoreB: "", saved: false });
    }

    // Emitir un warning por tipo de restricción relajada en esta ronda (D-09, D-11)
    for (const constraint of constraintsRelaxed) {
      let message;
      if (constraint === "partner_repeat") {
        message = `Ronda ${r + 1}: se repite una pareja (no había otra combinación posible)`;
      } else if (constraint === "court_repeat") {
        message = `Ronda ${r + 1}: algún jugador repite pista (no había otra combinación posible)`;
      } else {
        message = `Ronda ${r + 1}: dos jugadores avanzados forman pareja (no había otra combinación posible)`;
      }
      warnings.push({ round: r + 1, constraint, message });
    }

    rounds.push({ courts: cs, sittingOut });

    recordRound(cs, sittingOut, active);
  }

  return { rounds, warnings };
}

function highLevelClash(pair) {
  return pair.every((p) => (p.level || 0) >= 3) ? 1 : 0;
}

function matchBalance(pA, pB) {
  const sumA = pA.reduce((s, p) => s + (p.level || 0), 0);
  const sumB = pB.reduce((s, p) => s + (p.level || 0), 0);
  return Math.abs(sumA - sumB);
}

function bestSplit(g, ph) {
  const opts = [
    [
      [g[0], g[1]],
      [g[2], g[3]],
    ],
    [
      [g[0], g[2]],
      [g[1], g[3]],
    ],
    [
      [g[0], g[3]],
      [g[1], g[2]],
    ],
  ];
  let best = opts[0],
    bs = Infinity;
  opts.forEach(([pA, pB]) => {
    const sc =
      (ph[pk(pA[0].id, pA[1].id)] || 0) * 12 +
      (ph[pk(pB[0].id, pB[1].id)] || 0) * 12 +
      highLevelClash(pA) * 15 +
      highLevelClash(pB) * 15 +
      matchBalance(pA, pB) * Math.floor(12 * PENALTY.MATCH_IMBALANCE / PENALTY.PARTNER_REPEAT);
    if (sc < bs) {
      bs = sc;
      best = [pA, pB];
    }
  });
  return best;
}

export function buildFirstRoundAmericano(
  entities,
  courts,
  mode = "individual",
) {
  const isPairs = mode === "pairs";
  const units = isPairs ? 2 : 4;
  const activeCourts = Math.min(courts, Math.floor(entities.length / units));
  const cs = [];

  if (isPairs) {
    const all = shuffle(entities);
    const act = all.slice(0, activeCourts * units);
    const sit = all.slice(activeCourts * units);
    for (let c = 0; c < activeCourts; c++) {
      cs.push({
        pairA: act[c * 2],
        pairB: act[c * 2 + 1],
        scoreA: "",
        scoreB: "",
        saved: false,
      });
    }
    return { courts: cs, sittingOut: sit };
  }

  // Individual: group by level desc (shuffle within each level group), then split into
  // top half + bottom half — interleaved indexing [c] / [c + activeCourts] spreads
  // advanced players across courts instead of concentrating them on court 0.
  const sorted = levelSortedWithShuffle(entities);
  const act = sorted.slice(0, activeCourts * units);
  const sit = sorted.slice(activeCourts * units);
  const topH = act.slice(0, activeCourts * 2);
  const botH = act.slice(activeCourts * 2);
  const groups = [];
  for (let c = 0; c < activeCourts; c++) {
    groups.push([topH[c * 2], topH[c * 2 + 1], botH[c * 2], botH[c * 2 + 1]]);
  }
  for (const g of shuffle(groups)) {
    const [pA, pB] = bestSplit(g, {});
    cs.push({ pairA: pA, pairB: pB, scoreA: "", scoreB: "", saved: false });
  }
  return { courts: cs, sittingOut: sit };
}

export function buildRoundAmericano(entities, n, ph, soh, mode = "individual") {
  const isPairs = mode === "pairs";
  const units = isPairs ? 2 : 4;
  const sorted = [...entities].sort((a, b) =>
    b.pts !== a.pts ? b.pts - a.pts : b.gf - b.gc - (a.gf - a.gc),
  );
  const activeCourts = Math.min(n, Math.floor(sorted.length / units));
  const cnt = sorted.length - activeCourts * units;
  let active = sorted, sittingOut = [];
  if (cnt > 0) {
    // Descansa quien menos veces lo ha hecho, sea cual sea su posición; a igualdad, el peor clasificado.
    const pool = sorted
      .map((p) => ({ ...p, ss: soh[p.id] || 0 }))
      .sort((a, b) => a.ss !== b.ss ? a.ss - b.ss : a.pts - b.pts);
    const ids = new Set(pool.slice(0, cnt).map((p) => p.id));
    sittingOut = sorted.filter((p) => ids.has(p.id));
    active = sorted.filter((p) => !ids.has(p.id));
  }
  const cs = [];
  if (isPairs) {
    for (let c = 0; c < activeCourts; c++) {
      cs.push({
        pairA: active[c * 2],
        pairB: active[c * 2 + 1],
        scoreA: "",
        scoreB: "",
        saved: false,
      });
    }
  } else {
    const topH = active.slice(0, activeCourts * 2);
    const botH = active.slice(activeCourts * 2);
    const groups = [];
    for (let c = 0; c < activeCourts; c++) {
      groups.push([topH[c * 2], topH[c * 2 + 1], botH[c * 2], botH[c * 2 + 1]]);
    }
    for (const g of shuffle(groups)) {
      const [pA, pB] = bestSplit(g, ph);
      cs.push({ pairA: pA, pairB: pB, scoreA: "", scoreB: "", saved: false });
    }
  }
  return { courts: cs, sittingOut };
}

// ── Posiciones y podio ───────────────────────────────────────────────────

// Orden de la tabla: puntos, luego diferencia de games y, si siguen igualados, games a favor. Así el
// podio no depende de en qué orden se cargaron los jugadores.
export function americanoStandings(entities) {
  return [...(entities || [])].sort(
    (a, b) => b.pts - a.pts || b.gf - b.gc - (a.gf - a.gc) || b.gf - a.gf,
  );
}

// Campeón, subcampeón y tercero (si hay al menos tres) según la tabla ya ordenada.
export function americanoPodium(standings) {
  const [champion = null, runnerUp = null, third = null] = standings || [];
  return { champion, runnerUp, third };
}

// Partidos jugados en las rondas cerradas. En individual cada lado de una pista es una lista de
// jugadores; con parejas fijas es la propia pareja.
export function americanoMatchesPlayed(id, rounds) {
  const inSide = (side) => (Array.isArray(side) ? side.some((p) => p?.id === id) : side?.id === id);
  return (rounds || []).reduce(
    (n, r) => n + (r.courts || []).filter((c) => inSide(c.pairA) || inSide(c.pairB)).length,
    0,
  );
}

// ── Nombres repetidos ────────────────────────────────────────────────────

// Clave para comparar nombres: sin mayúsculas ni espacios de más.
export const normalizeName = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase();

// ¿Ya hay un jugador con ese nombre? Sirve para avisar al cargarlo, sin bloquear.
export function isDuplicateName(name, players) {
  const key = normalizeName(name);
  return key !== "" && (players || []).some((p) => normalizeName(p.name) === key);
}

// Nombres (normalizados) que aparecen más de una vez en la lista, para marcarlos.
export function duplicateNameKeys(players) {
  const seen = new Set();
  const dup = new Set();
  (players || []).forEach((p) => {
    const key = normalizeName(p.name);
    if (!key) return;
    if (seen.has(key)) dup.add(key);
    seen.add(key);
  });
  return dup;
}

// ── Cantidad de rondas ───────────────────────────────────────────────────

// Con una sola ronda cada jugador juega un único partido con una única pareja: no hay Americano.
export const MIN_ROUNDS = 2;

// Rondas reales de un Americano Clásico: las fijadas o, si se deja "Ilimitadas", jugadores menos uno con
// un tope de 12.
export const classicTotalRounds = (count, maxRounds) => maxRounds ?? Math.min(count - 1, 12);

// ¿Todos juegan los mismos partidos? Con jugadores (o parejas) de sobra descansan `restPerRound` por
// ronda; si esos descansos no se reparten exactos, unos juegan un partido más que otros. Devuelve null
// cuando nadie descansa.
export function restBalance({ count, courts, mode, rounds }) {
  const units = mode === "pairs" ? 2 : 4;
  const activeCourts = Math.min(courts, Math.floor(count / units));
  const restPerRound = count - activeCourts * units;
  if (restPerRound <= 0) return null;
  const totalRests = rounds * restPerRound;
  const baseRests = Math.floor(totalRests / count);
  const extra = totalRests % count; // entidades que descansan una vez más
  if (extra === 0) return { equal: true, restPerRound, plays: rounds - baseRests };
  return {
    equal: false,
    restPerRound,
    more: { count: count - extra, plays: rounds - baseRests },
    less: { count: extra, plays: rounds - baseRests - 1 },
  };
}

// ¿Descansa alguien en alguna ronda? Si no, la pestaña "Descansos" no aporta nada y se oculta.
export function anyoneRests(rounds) {
  return Array.isArray(rounds) && rounds.some((r) => r?.sittingOut?.length > 0);
}

// ── Nombres de pista ─────────────────────────────────────────
// Nombre que el organizador dio a cada pista (t.config.courtNames, por índice). Vacío o ausente → "Pista N".
export const COURT_NAME_MAX = 20;
export function courtLabel(courtNames, i, upper = false) {
  const raw = Array.isArray(courtNames) ? courtNames[i] : "";
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, COURT_NAME_MAX) : "";
  const label = name || `Pista ${i + 1}`;
  return upper ? label.toLocaleUpperCase("es") : label;
}

// Deja courtNames con exactamente `courts` entradas (recorta o completa con vacío) y sin espacios de sobra.
export function normalizeCourtNames(courtNames, courts) {
  const arr = Array.isArray(courtNames) ? courtNames : [];
  return Array.from({ length: courts }, (_, i) => (typeof arr[i] === "string" ? arr[i].trim().replace(/\s+/g, " ").slice(0, COURT_NAME_MAX) : ""));
}

// Frase para el organizador sobre cómo quedan repartidos los partidos.
export function restBalanceText(b, isPairs) {
  if (!b) return "";
  if (b.equal) return `Todos juegan ${b.plays} ${b.plays === 1 ? "partido" : "partidos"}.`;
  const noun = (n) => (isPairs ? (n === 1 ? "pareja" : "parejas") : (n === 1 ? "jugador" : "jugadores"));
  const verb = (n) => (n === 1 ? "jugará" : "jugarán");
  const games = (n) => (n === 1 ? "partido" : "partidos");
  return `${b.more.count} ${noun(b.more.count)} ${verb(b.more.count)} ${b.more.plays} ${games(b.more.plays)} y ${b.less.count} ${verb(b.less.count)} ${b.less.plays}.`;
}

// Cantidades de rondas (desde el mínimo, hasta 12) con las que todos juegan lo mismo.
export function fairRoundOptions({ count, courts, mode }) {
  const options = [];
  for (let rounds = MIN_ROUNDS; rounds <= 12; rounds++) {
    const b = restBalance({ count, courts, mode, rounds });
    if (b?.equal) options.push({ rounds, plays: b.plays });
  }
  return options;
}

// Corregir una pista: sigue guardada (la tabla y el espectador ven el resultado anterior) y solo se marca
// como en edición hasta que el organizador guarde el nuevo o cancele.
export function startEditCourt(currentRound, ci) {
  return (currentRound || []).map((c, i) => (i === ci ? { ...c, editing: true } : c));
}

// Elimina el resultado de una pista de la ronda actual: queda sin jugar, como antes de cargarlo.
export function clearCourtResult(currentRound, ci) {
  return (currentRound || []).map((c, i) => (i === ci ? { ...c, scoreA: "", scoreB: "", saved: false, editing: false } : c));
}

// Lo que ve el organizador: la pista en edición aparece con sus casillas abiertas.
export function adminCourtView(court) {
  return court?.editing ? { ...court, saved: false } : court;
}

// Todas las pistas de la ronda cerradas y ninguna abierta para corregir.
export function roundAllSaved(currentRound) {
  return (currentRound || []).every((c) => c.saved && !c.editing);
}

// Los puntos se suman al cerrar cada ronda: el título dice hasta cuál cuenta la tabla.
export function standingsTitle(roundNum, finished) {
  if (finished) return "🏆 Tabla final";
  if (roundNum <= 1) return "🏆 Tabla (se actualiza al cerrar cada ronda)";
  return `🏆 Tabla tras la ronda ${roundNum - 1}`;
}

// ¿Hay algún resultado cerrado? Sin él todos están a cero y no hay a quién premiar.
export function hasStandingsData(rows) {
  return (rows || []).some((r) => r.pts > 0 || r.gf > 0 || r.gc > 0);
}

// Cuántas rondas tiene el torneo: las precalculadas (Americano y Manual) mandan sobre el número de rondas de la
// configuración, que en Manual puede ser un resto de antes de elegir Manual. Null = sin límite.
export function americanoTotalRounds(t) {
  return t?.precomputedRounds?.length || t?.config?.maxRounds || null;
}

// El organizador puede cerrar el torneo sin esperar a la última ronda (imprevistos, lluvia, falta de tiempo),
// a partir del mínimo de rondas. En la última ronda ya existe el botón "Finalizar Torneo".
export function canFinishAnyRound(t) {
  return t?.status !== "finished" && (t?.roundNum ?? 0) >= MIN_ROUNDS;
}

// Si el torneo termina (o terminaría) con menos rondas de las planteadas: { played, total }; si no, null.
// En juego, la ronda en curso cuenta como jugada porque solo se finaliza con todas las pistas guardadas.
export function roundsShortfall(t) {
  const total = americanoTotalRounds(t);
  const played = t?.status === "finished" ? (t.rounds?.length ?? 0) : (t?.roundNum ?? 0);
  return total && played < total ? { played, total } : null;
}

// Quiénes han jugado menos partidos que el resto (descansos desiguales). En juego cuenta la ronda en curso.
export function matchesBehind(t) {
  const rounds = [...(t?.rounds || []), ...(t?.status !== "finished" && t?.currentRound?.length ? [{ courts: t.currentRound }] : [])];
  const isPairs = t?.config?.mode === "pairs";
  const rows = (isPairs ? t?.pairs : t?.players) || [];
  const played = rows.map((p) => ({ name: isPairs ? `${p.p1} / ${p.p2}` : p.name, n: americanoMatchesPlayed(p.id, rounds) }));
  const max = Math.max(0, ...played.map((p) => p.n));
  return played.filter((p) => p.n < max).map((p) => p.name);
}

export function finishedSubtitle(t) {
  const s = roundsShortfall(t);
  return s ? `🏁 Torneo finalizado · ${s.played} de ${s.total} rondas` : "🏁 Torneo finalizado";
}

export function finishNowMessage(t) {
  const s = roundsShortfall(t);
  if (!s) return "Al finalizar el torneo los resultados de esta ronda se cierran y ya no se podrán modificar. ¿Finalizar el torneo?";
  const left = s.total - s.played;
  const behind = matchesBehind(t);
  const uneven = behind.length ? ` Jugaron menos partidos que el resto: ${behind.join(", ")}.` : "";
  return `Solo se han jugado ${s.played} de ${s.total} rondas planteadas. ${left === 1 ? "La ronda restante no se jugará" : `Las ${left} restantes no se jugarán`} y la clasificación final se calculará con las rondas jugadas.${uneven} Los resultados ya no se podrán modificar. ¿Finalizar el torneo?`;
}

// Mensaje de error si la cantidad de rondas no vale, o null si es válida.
export function roundsCountError(n) {
  return Number.isInteger(n) && n >= MIN_ROUNDS ? null : `Mínimo ${MIN_ROUNDS} rondas`;
}
