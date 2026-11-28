import { useState, useMemo, useEffect, useContext } from "react";
import { generateRules, TOURNAMENT_TYPES } from "../../logic/constants";
import { pk } from "../../logic/utils";
import { standingsLabels } from "../../logic/standings";
import { buildRoundAmericano, americanoStandings, americanoPodium, americanoMatchesPlayed, canFinishAnyRound, startEditCourt, clearCourtResult, adminCourtView, roundAllSaved, standingsTitle, hasStandingsData, anyoneRests, courtLabel, americanoTotalRounds, roundsShortfall, matchesBehind, finishedSubtitle, finishNowMessage } from "../../logic/americano";
import { THeader, Tabs, SimpleModal } from "../shared/Components";
import { RoleContext } from "../shared/RoleContext";
import { helperAllows } from "../../logic/helpers";
import History from "../shared/History";
import CourtNamesEditor from "../shared/CourtNamesEditor";
import PodiumCard from "../shared/PodiumCard";
import { validateGamesScore, clearScoreInputs } from "../../logic/sets";
import { scoreInputProps } from "../../logic/scoreInput";
import MatchShell from "../shared/match/MatchShell";
import MatchActions from "../shared/match/MatchActions";
import PairNames from "../shared/match/PairNames";
import { ScoreBox, ScoreInput } from "../shared/match/ScoreBox";
import { useClearOnSaved, matchSig } from "../../hooks/useClearOnSaved";

const ACCENT = TOURNAMENT_TYPES.find((tt) => tt.id === "americano").color;

const LEVELS = [
  { id: 0, label: "Sin definir",  short: "-", color: "#64748b" },
  { id: 1, label: "Principiante", short: "P", color: "#94a3b8" },
  { id: 2, label: "Intermedio",   short: "M", color: "#38bdf8" },
  { id: 3, label: "Avanzado",     short: "A", color: "#84cc16" },
];

function PTag({ p }) {
  const lvl = LEVELS[p.level ?? 0];
  if (!lvl || p.level === 0) return null;
  return (
    <span
      className="inline-block text-[10px] font-bold rounded-[4px] p-[1px_4px] ml-[5px] align-middle"
      style={{ background: lvl.color + "20", color: lvl.color }}
    >
      {lvl.short}
    </span>
  );
}

export default function PlayAmericano({ t, serverT, code, isAdmin, persist, copyCode, onEditTournament }) {
  const [tab, setTab] = useState("courts");
  // Si la pestaña Descansos deja de existir (nadie descansa), volver a Pistas
  const restsVisible = anyoneRests(t.precomputedRounds);
  useEffect(() => { if (tab === "descansos" && !restsVisible) setTab("courts"); }, [tab, restsVisible]);
  const [ls, setLs] = useState({});
  // Si otra pantalla guarda un partido, lo escrito aquí sin guardar queda obsoleto
  useClearOnSaved((serverT?.currentRound || []).map((c, i) => ({ key: i, sig: matchSig(c) })), setLs, serverT?._ownWrite);
  const [viewingRound, setViewingRound] = useState(null); // null = ronda actual
  const [search, setSearch] = useState(null); // null = todos, playerID/pairID = filtrado
  const [modalMsg, setModalMsg] = useState(null);
  const [deleteCi, setDeleteCi] = useState(null); // pista cuyo resultado se va a eliminar (pide confirmación)
  const [showLevelsToggle, setShowLevelsToggle] = useState(true);
  // El ayudante solo ve niveles y renombra jugadores si el dueño lo activó (t.helperPerms)
  const { isHelper } = useContext(RoleContext);
  const seeLevels = isAdmin && helperAllows(isHelper, t, "levels");
  const canRename = isAdmin && helperAllows(isHelper, t, "rename");
  const showLevelsEff = seeLevels && showLevelsToggle;

  // Tras recargar con una pista en edición, las casillas arrancan con el resultado que había
  useEffect(() => {
    if (!isAdmin) return;
    (t.currentRound || []).forEach((c, ci) => {
      if (c.editing) {
        setLs((prev) => (prev[`${ci}_A`] !== undefined ? prev : { ...prev, [`${ci}_A`]: String(c.scoreA), [`${ci}_B`]: String(c.scoreB) }));
      }
    });
  }, [t.currentRound, isAdmin]);

  async function onSave(ci, isCancel = false) {
    const court = t.currentRound[ci];
    const a = parseInt(
      isCancel ? court.scoreA : (ls[`${ci}_A`] ?? court.scoreA),
    );
    const b = parseInt(
      isCancel ? court.scoreB : (ls[`${ci}_B`] ?? court.scoreB),
    );
    if (isNaN(a) || isNaN(b) || a < 0 || b < 0 || a === b) return;
    const cr = t.currentRound.map((c, i) =>
      i === ci
        ? { ...c, scoreA: String(a), scoreB: String(b), saved: true, editing: false }
        : c,
    );
    try {
      // Lo escrito se conserva hasta que el guardado entre: si falla, la pista vuelve con el marcador puesto
      const ok = await persist({ ...t, currentRound: cr, scoringStarted: true });
      if (ok) setLs((prev) => clearScoreInputs(prev, ci, ls));
    } catch (err) {
      console.error("Error al guardar resultado:", err);
      setModalMsg("No se pudo guardar el resultado. Intenta de nuevo.");
    }
  }

  async function onEdit(ci) {
    const court = t.currentRound[ci];
    setLs((prev) => ({
      ...prev,
      [`${ci}_A`]: court.scoreA,
      [`${ci}_B`]: court.scoreB,
    }));
    const cr = startEditCourt(t.currentRound, ci);
    try {
      await persist({ ...t, currentRound: cr });
    } catch (err) {
      console.error("Error al editar resultado:", err);
      // Revertir ls para que la pista no quede en estado de edición sin respaldo
      setLs((prev) => {
        const n = { ...prev };
        delete n[`${ci}_A`];
        delete n[`${ci}_B`];
        return n;
      });
      setModalMsg("No se pudo editar el resultado. Intenta de nuevo.");
    }
  }

  async function onDeleteResult(ci) {
    setDeleteCi(null);
    const cr = clearCourtResult(t.currentRound, ci);
    try {
      const ok = await persist({ ...t, currentRound: cr });
      if (ok) setLs((prev) => clearScoreInputs(prev, ci, prev));
      else setModalMsg("No se pudo eliminar el resultado. Intenta de nuevo.");
    } catch (err) {
      console.error("Error al eliminar resultado:", err);
      setModalMsg("No se pudo eliminar el resultado. Intenta de nuevo.");
    }
  }

  async function onNext() {
    if (!roundAllSaved(t.currentRound)) return;
    const isPairs = t.config.mode === "pairs";
    const entityKey = isPairs ? "pairs" : "players";
    let np = t[entityKey].map((p) => ({ ...p }));
    const nh = { ...t.partnerHistory };
    const nso = { ...t.sitOutHistory };
    t.sittingOut.forEach((p) => {
      nso[p.id] = (nso[p.id] || 0) + 1;
    });
    t.currentRound.forEach((court) => {
      const a = parseInt(court.scoreA),
        b = parseInt(court.scoreB);
      if (isPairs) {
        [court.pairA, court.pairB].forEach((pair, pi) => {
          const won = pi === 0 ? a > b : b > a;
          const p = np.find((x) => x.id === pair.id);
          if (p) {
            p.pts += won ? 1 : 0;
            p.gf += pi === 0 ? a : b;
            p.gc += pi === 0 ? b : a;
          }
        });
      } else {
        [court.pairA, court.pairB].forEach((pair, pi) => {
          nh[pk(pair[0].id, pair[1].id)] =
            (nh[pk(pair[0].id, pair[1].id)] || 0) + 1;
          const won = pi === 0 ? a > b : b > a;
          pair.forEach(({ id }) => {
            const p = np.find((x) => x.id === id);
            if (p) {
              p.pts += won ? 1 : 0;
              p.gf += pi === 0 ? a : b;
              p.gc += pi === 0 ? b : a;
            }
          });
        });
      }
    });
    let nc, nSit;
    if (t.precomputedRounds?.length && t.precomputedRounds[t.roundNum]) {
      const preRound = t.precomputedRounds[t.roundNum];
      nc = preRound.courts.map(c => ({ ...c, scoreA: "", scoreB: "", saved: false }));
      nSit = preRound.sittingOut;
    } else {
      ({ courts: nc, sittingOut: nSit } = buildRoundAmericano(
        np,
        t.config.courts,
        nh,
        nso,
        t.config.mode,
      ));
    }
    const newRounds = [
      ...t.rounds,
      { num: t.roundNum, courts: t.currentRound, sittingOut: t.sittingOut },
    ];
    setLs({});
    try {
      await persist({
        ...t,
        [entityKey]: np,
        rounds: newRounds,
        currentRound: nc,
        sittingOut: nSit,
        partnerHistory: nh,
        sitOutHistory: nso,
        roundNum: t.roundNum + 1,
      });
    } catch (err) {
      console.error("Error al avanzar ronda:", err);
      setModalMsg("No se pudo avanzar de ronda. Intenta de nuevo.");
    }
  }

  async function onFinish() {
    if (!roundAllSaved(t.currentRound)) return;
    const isPairsF = t.config.mode === "pairs";
    const entityKeyF = isPairsF ? "pairs" : "players";
    let np = t[entityKeyF].map((p) => ({ ...p }));
    const nh = { ...t.partnerHistory };
    const nso = { ...t.sitOutHistory };
    t.sittingOut.forEach((p) => { nso[p.id] = (nso[p.id] || 0) + 1; });
    t.currentRound.forEach((court) => {
      const a = parseInt(court.scoreA), b = parseInt(court.scoreB);
      if (isPairsF) {
        [court.pairA, court.pairB].forEach((pair, pi) => {
          const won = pi === 0 ? a > b : b > a;
          const p = np.find((x) => x.id === pair.id);
          if (p) { p.pts += won ? 1 : 0; p.gf += pi === 0 ? a : b; p.gc += pi === 0 ? b : a; }
        });
      } else {
        [court.pairA, court.pairB].forEach((pair, pi) => {
          nh[pk(pair[0].id, pair[1].id)] = (nh[pk(pair[0].id, pair[1].id)] || 0) + 1;
          const won = pi === 0 ? a > b : b > a;
          pair.forEach(({ id }) => {
            const p = np.find((x) => x.id === id);
            if (p) { p.pts += won ? 1 : 0; p.gf += pi === 0 ? a : b; p.gc += pi === 0 ? b : a; }
          });
        });
      }
    });
    const newRounds = [
      ...t.rounds,
      { num: t.roundNum, courts: t.currentRound, sittingOut: t.sittingOut },
    ];
    setLs({});
    try {
      await persist({
        ...t,
        [entityKeyF]: np,
        rounds: newRounds,
        currentRound: [],
        sittingOut: [],
        partnerHistory: nh,
        sitOutHistory: nso,
        roundNum: t.roundNum + 1,
        status: "finished",
      });
    } catch (err) {
      console.error("Error al finalizar torneo:", err);
      setModalMsg("No se pudo finalizar el torneo. Intenta de nuevo.");
    }
  }

  const isPairs = t.config.mode === "pairs";
  const entityKey = isPairs ? "pairs" : "players";
  const standings = americanoStandings(t[entityKey]);
  const allSaved = roundAllSaved(t.currentRound);
  const totalRounds = americanoTotalRounds(t);
  const isLastRound = !!(totalRounds && t.roundNum >= totalRounds);
  // Los torneos ya terminados antes de existir el estado "finished" se reconocen por el contador de ronda
  const isFinished = !!(
    t.status === "finished"
    || (totalRounds && t.roundNum > totalRounds)
  );
  const podium = isFinished ? americanoPodium(standings) : null;
  // Finalizado antes de la última ronda: las rondas que no se jugaron no se enseñan como futuras
  const early = isFinished ? roundsShortfall(t) : null;
  // Terminado antes de tiempo: los avisos del sorteo de rondas que no se jugaron ya no importan
  const shownWarnings = (t.roundWarnings || []).filter((w) => !early || !w.round || w.round <= t.rounds.length);
  const shownPre = early ? t.precomputedRounds?.slice(0, t.rounds.length) : t.precomputedRounds;
  // Terminado: se enseña la última ronda jugada en lugar de una ronda actual que ya no existe
  const shownRound = viewingRound ?? (isFinished && t.rounds?.length ? t.rounds.length : null);

  const allPlayers = isPairs
    ? [...(t.pairs || [])].sort((a, b) => `${a.p1} ${a.p2}`.localeCompare(`${b.p1} ${b.p2}`))
        .map((p) => ({ id: p.id, label: `${p.p1} / ${p.p2}` }))
    : [...(t.players || [])].sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => ({ id: p.id, label: p.name }));

  function matchesSearch(court) {
    if (!search) return true;
    const ids = isPairs
      ? [court.pairA?.id, court.pairB?.id]
      : [...(court.pairA || []).map((p) => p.id), ...(court.pairB || []).map((p) => p.id)];
    return ids.map(String).includes(String(search));
  }

  return (
    <div className="pb-20">
      <THeader
        t={t}
        code={code}
        isAdmin={isAdmin}
        copyCode={copyCode}
        subtitle={isFinished ? finishedSubtitle(t) : `Ronda ${t.roundNum} de ${t.precomputedRounds?.length ? t.precomputedRounds.length : (t.config.maxRounds || "∞")}`}
        onEdit={isAdmin ? onEditTournament : undefined}
      />
      <div className="p-4">
        {isAdmin && shownWarnings.length > 0 && (
          <WarningsBanner warnings={shownWarnings} manual={t.config.matchmaking === "manual"} />
        )}
        <Tabs
          tabs={[
            ["courts", "⚔️ Pistas"],
            ["standings", "🏆 Posiciones"],
            ["history", "📜 Historial"],
            ["rules", "📖 Reglas"],
            ...(anyoneRests(shownPre) ? [["descansos", "💤 Descansos"]] : []),
          ]}
          active={tab}
          setActive={setTab}
        />
      </div>
      <div className="px-4">
        {tab === "courts" && (
          <>
            {podium?.champion && <PodiumCard podium={podium} hasThird={!!podium.third} finished />}
            <EarlyFinishNotice shortfall={early} behind={early ? matchesBehind(t) : []} />
            {/* ── Filtro por jugador ── */}
            <div className="w-full sm:max-w-xs mb-4">
              <label className="text-xs text-gray-500 font-semibold block mb-1.5">🔍 Filtrar por jugador</label>
              <select
                value={search ?? ""}
                onChange={(e) => setSearch(e.target.value === "" ? null : e.target.value)}
                className="w-full bg-[#1f2937] border border-gray-700 rounded-xl text-gray-50 px-4 py-2.5 text-sm outline-none"
              >
                <option value="">👥 Todos los jugadores</option>
                {allPlayers.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>

            {/* ── Toggle niveles ── */}
            {seeLevels && t.config.useLevels && t.config.mode !== "pairs" && (
              <div className="flex justify-end mb-2">
                <button
                  onClick={() => setShowLevelsToggle(v => !v)}
                  className="bg-transparent border-0 cursor-pointer flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: showLevelsToggle ? "#38bdf8" : "#475569" }}
                >
                  <span className="text-base">{showLevelsToggle ? "👁️" : "🙈"}</span>
                  {showLevelsToggle ? "Ocultar niveles" : "Mostrar niveles"}
                </button>
              </div>
            )}

            {search ? (
              <AllRoundsPlayerView
                t={t}
                isAdmin={isAdmin}
                ls={ls}
                setLs={setLs}
                onSave={onSave}
                onEdit={onEdit}
                onDelete={isAdmin ? (ci) => setDeleteCi(ci) : undefined}
                matchesSearch={matchesSearch}
                useLevels={!!t.config.useLevels}
                showLevelsToggle={showLevelsEff}
                search={search}
                finishedEarly={!!early}
              />
            ) : (
              <>
                {/* ── Tabs de rondas ── */}
                {(t.precomputedRounds?.length || t.rounds?.length > 0) && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1 mb-4">
                    {t.precomputedRounds?.length
                      ? t.precomputedRounds.slice(0, early ? t.rounds.length : undefined).map((_, i) => {
                          const rNum = i + 1;
                          const isCurrent = rNum === t.roundNum;
                          const isFuture = rNum > t.roundNum;
                          const isActive = isCurrent ? shownRound === null : shownRound === rNum;
                          return (
                            <button
                              key={i}
                              onClick={() => setViewingRound(isCurrent ? null : rNum)}
                              className="shrink-0 p-[6px_12px] rounded-lg text-[13px] font-bold border-0 cursor-pointer"
                              style={{
                                background: isActive ? "#0284c7" : isFuture ? "#111827" : "#1f2937",
                                color: isActive ? "#fff" : isFuture ? "#334155" : "#64748b",
                              }}
                            >
                              R{rNum}{isCurrent ? " ●" : ""}
                            </button>
                          );
                        })
                      : <>
                          {t.rounds.map((r, i) => (
                            <button
                              key={i}
                              onClick={() => setViewingRound(i + 1)}
                              className="shrink-0 p-[6px_12px] rounded-lg text-[13px] font-bold border-0 cursor-pointer"
                              style={{
                                background: shownRound === i + 1 ? "#0284c7" : "#1f2937",
                                color: shownRound === i + 1 ? "#fff" : "#64748b",
                              }}
                            >
                              R{r.num || i + 1}
                            </button>
                          ))}
                          {!isFinished && <button
                            onClick={() => setViewingRound(null)}
                            className="shrink-0 p-[6px_12px] rounded-lg text-[13px] font-bold border-0 cursor-pointer"
                            style={{
                              background: viewingRound === null ? "#0284c7" : "#1f2937",
                              color: viewingRound === null ? "#fff" : "#94a3b8",
                            }}
                          >
                            R{t.roundNum} ●
                          </button>}
                        </>
                    }
                  </div>
                )}

                {shownRound !== null ? (
                  (t.precomputedRounds?.length && !early && shownRound > t.roundNum) ? (
                    <FutureRound
                      manual={t.config.matchmaking === "manual"}
                      courtNames={t.config.courtNames}
                      round={t.precomputedRounds[shownRound - 1]}
                      roundNum={shownRound}
                      matchesSearch={matchesSearch}
                      isAdmin={isAdmin}
                      useLevels={!!t.config.useLevels}
                      showLevelsToggle={showLevelsEff}
                      players={t.players}
                    />
                  ) : (
                    <HistoryRound
                      courtNames={t.config.courtNames}
                      round={t.rounds[shownRound - 1]}
                      roundNum={shownRound}
                      matchesSearch={matchesSearch}
                      isAdmin={isAdmin}
                      useLevels={!!t.config.useLevels}
                      showLevelsToggle={showLevelsEff}
                      players={t.players}
                    />
                  )
                ) : (
                  <CourtsAmericano
                    t={t}
                    isAdmin={isAdmin}
                    canRename={canRename}
                    ls={ls}
                    setLs={setLs}
                    allSaved={allSaved}
                    onSave={onSave}
                    onNext={onNext}
                    onFinish={onFinish}
                    onEdit={onEdit}
                onDelete={isAdmin ? (ci) => setDeleteCi(ci) : undefined}
                    matchesSearch={matchesSearch}
                    persist={persist}
                    isFinished={isFinished}
                    isLastRound={isLastRound}
                    showLevelsToggle={showLevelsEff}
                  />
                )}
              </>
            )}
          </>
        )}
        {tab === "standings" && (
          <StandingsAmericano labels={standingsLabels(t.config)} rows={standings} rounds={t.rounds} podium={podium} finished={isFinished} early={early} behind={early ? matchesBehind(t) : []} roundNum={t.roundNum} useLevels={!!t.config.useLevels && t.config.mode !== "pairs"} isAdmin={seeLevels} showLevelsToggle={showLevelsEff} setShowLevelsToggle={setShowLevelsToggle} />
        )}
        {tab === "history" && (
          <>
            <div className="w-full sm:max-w-xs mb-4">
              <label className="text-xs text-gray-500 font-semibold block mb-1.5">🔍 Filtrar por jugador</label>
              <select
                value={search ?? ""}
                onChange={(e) => setSearch(e.target.value === "" ? null : e.target.value)}
                className="w-full bg-[#1f2937] border border-gray-700 rounded-xl text-gray-50 px-4 py-2.5 text-sm outline-none"
              >
                <option value="">👥 Todos los jugadores</option>
                {allPlayers.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>
            <History courtNames={t.config.courtNames} rounds={t.rounds} matchesSearch={matchesSearch} />
          </>
        )}
        {tab === "rules" && (
          <div className="bg-[#1e293b] p-5 rounded-xl">
            <h3 className="text-[18px] font-extrabold text-[#38bdf8] mb-4">
              Reglas del Torneo Americano
            </h3>
            <ul className="text-[#cbd5e1] text-sm leading-[1.6] pl-5 list-disc">
              {generateRules(t.type, t.config, { numRounds: early ? early.total : t.precomputedRounds?.length, playedRounds: early?.played }).map((rule, i) => (
                <li key={i} className="mb-2.5">
                  {rule}
                </li>
              ))}
            </ul>
          </div>
        )}
        {tab === "descansos" && anyoneRests(shownPre) && (
          <div className="max-w-lg mx-auto">
            <p className="text-xs text-gray-500 font-semibold mb-3">Jugadores que descansan por ronda</p>
            {shownPre.map((round, i) => {
              const rNum = i + 1;
              const isCurrent = rNum === t.roundNum;
              const names = round.sittingOut?.length
                ? round.sittingOut.map(p => p.name).join(", ")
                : "Nadie descansa";
              return (
                <div
                  key={i}
                  className={`flex items-center gap-3 px-4 py-2.5 rounded-xl mb-1.5 text-sm ${
                    isCurrent
                      ? "bg-yellow-400/10 border border-yellow-400/20"
                      : "bg-[#1f2937] border border-gray-700"
                  }`}
                >
                  <span className={`font-black text-xs shrink-0 w-8 ${isCurrent ? "text-yellow-400" : "text-gray-500"}`}>
                    R{rNum}{isCurrent ? " ●" : ""}
                  </span>
                  <span className={isCurrent ? "text-yellow-200 font-medium" : "text-gray-400"}>
                    {names}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {modalMsg && <SimpleModal message={modalMsg} onClose={() => setModalMsg(null)} />}
      {deleteCi !== null && (
        <SimpleModal
          icon="🗑️"
          message="¿Eliminar este resultado? El partido quedará sin jugar y podrás cargarlo de nuevo."
          confirmLabel="Eliminar"
          onClose={() => setDeleteCi(null)}
          onConfirm={() => onDeleteResult(deleteCi)}
        />
      )}
    </div>
  );
}

function FilteredCurrentRound({ t, isAdmin, ls, setLs, onSave, onEdit, onDelete, matchesSearch, highlightId, useLevels, showLevelsToggle }) {
  const courts = (t.currentRound || [])
    .map((court, ci) => ({ court: isAdmin ? adminCourtView(court) : court, ci }))
    .filter(({ court }) => matchesSearch(court));

  const isSittingOut = courts.length === 0 && (t.sittingOut || []).some(
    (p) => String(p.id ?? p) === String(highlightId)
  );

  const showLevel = useLevels && isAdmin && showLevelsToggle;
  const playersDict = useMemo(() => {
    const dict = {};
    t.players?.forEach(p => { dict[p.id] = p; });
    return dict;
  }, [t.players]);

  function renderName(pair) {
    if (Array.isArray(pair)) {
      return pair.map((p) => {
        const isHighlighted = highlightId && String(p.id) === String(highlightId);
        const currentPlayer = playersDict[p.id] || p;
        const lvl = LEVELS[currentPlayer.level || 0];
        return (
          <span key={p.id} className={`text-sm leading-snug flex items-center gap-1 ${isHighlighted ? "font-black text-sky-300" : "font-bold text-gray-50"}`}>
            {p.name}
            {showLevel && currentPlayer.level > 0 && lvl && (
              <span className="text-[10px] font-bold rounded-[4px] p-[1px_4px]" style={{ background: lvl.color + "20", color: lvl.color }}>
                {lvl.short}
              </span>
            )}
          </span>
        );
      });
    }
    const isHighlighted = highlightId && String(pair?.id) === String(highlightId);
    return (
      <span className={`text-sm leading-snug ${isHighlighted ? "font-black text-sky-300" : "font-bold text-gray-50"}`}>
        {pair?.p1} / {pair?.p2}
      </span>
    );
  }

  return (
    <div className="bg-[#1f2937] rounded-2xl border border-gray-700 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-gray-700 flex items-center justify-between">
        <span className="text-xs font-bold text-gray-500 tracking-widest">RONDA {t.roundNum}</span>
        <span className="text-xs text-sky-400 font-semibold">● EN CURSO</span>
      </div>
      {courts.length === 0 ? (
        <div className="px-4 py-4 text-center text-sm text-amber-400 font-semibold">
          {isSittingOut ? "⏳ Descansa esta ronda" : "Sin partido asignado"}
        </div>
      ) : (
        courts.map(({ court, ci }) => {
          const scoreA = parseInt(court.scoreA);
          const scoreB = parseInt(court.scoreB);
          const wonA = !isNaN(scoreA) && !isNaN(scoreB) && scoreA > scoreB;
          const wonB = !isNaN(scoreA) && !isNaN(scoreB) && scoreB > scoreA;
          // Al corregir, las casillas parten del resultado guardado aunque no haya nada escrito todavía
          const shown = (side) => ls[`${ci}_${side}`] ?? (court.editing ? String(court[`score${side}`] ?? "") : undefined);
          const scoreError = validateGamesScore(shown("A"), shown("B"));
          const hasValid =
            shown("A") !== undefined && shown("B") !== undefined &&
            shown("A") !== "" && shown("B") !== "" && !scoreError;

          return (
            <div key={ci} className="px-4 py-4">
              <div className="text-xs font-bold text-gray-500 tracking-widest mb-3">{courtLabel(t.config.courtNames, ci, true)}</div>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-[10px]">
                <div className="flex flex-col items-end self-center">{renderName(court.pairA)}</div>
                <div className="flex items-center gap-1.5 self-center">
                  {court.saved ? (
                    <>
                      <div
                        onClick={() => isAdmin && onEdit(ci)}
                        className={`w-11 h-11 rounded-xl flex items-center justify-center text-xl font-black ${wonA ? "bg-green-500/10 border border-green-500/40 text-green-400" : "bg-gray-800 border border-gray-600 text-gray-400"} ${isAdmin ? "cursor-pointer" : ""}`}
                      >{court.scoreA}</div>
                      <span className="text-gray-600 font-black text-lg">-</span>
                      <div
                        onClick={() => isAdmin && onEdit(ci)}
                        className={`w-11 h-11 rounded-xl flex items-center justify-center text-xl font-black ${wonB ? "bg-green-500/10 border border-green-500/40 text-green-400" : "bg-gray-800 border border-gray-600 text-gray-400"} ${isAdmin ? "cursor-pointer" : ""}`}
                      >{court.scoreB}</div>
                    </>
                  ) : isAdmin ? (
                    <>
                      <input
                        type="number" min="0"
                        value={shown("A") ?? ""}
                        onChange={(e) => setLs((p) => ({ ...p, [`${ci}_A`]: e.target.value }))}
                        {...scoreInputProps}
                        className="w-11 h-11 rounded-xl bg-[#111827] border border-gray-700 text-center text-xl font-black text-sky-400 outline-none focus:border-sky-600 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="text-gray-600 font-black text-lg">-</span>
                      <input
                        type="number" min="0"
                        value={shown("B") ?? ""}
                        onChange={(e) => setLs((p) => ({ ...p, [`${ci}_B`]: e.target.value }))}
                        {...scoreInputProps}
                        className="w-11 h-11 rounded-xl bg-[#111827] border border-gray-700 text-center text-xl font-black text-sky-400 outline-none focus:border-sky-600 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                    </>
                  ) : (
                    <span className="text-gray-600 font-black text-lg">–</span>
                  )}
                </div>
                <div className="flex flex-col items-start self-center">{renderName(court.pairB)}</div>
              </div>
              {isAdmin && court.editing && (
                <div className="pt-3">
                  <button
                    type="button"
                    data-testid="btn-cancelar-edicion"
                    onClick={() => onSave(ci, true)}
                    className="w-full py-2.5 rounded-xl text-sm font-bold bg-red-700 hover:bg-red-600 text-white cursor-pointer transition-colors"
                  >
                    ✕ Cancelar
                  </button>
                  {onDelete && (
                    <button
                      type="button"
                      data-testid="btn-eliminar-resultado"
                      onClick={() => onDelete(ci)}
                      className="block mx-auto mt-3 text-xs font-semibold text-gray-400 hover:text-gray-200 bg-transparent border-0 cursor-pointer transition-colors"
                    >
                      🗑 Eliminar resultado
                    </button>
                  )}
                </div>
              )}
              {isAdmin && !court.saved && scoreError && (
                <div data-testid="score-error" className="pt-3 text-center text-[12px] text-amber-400 font-bold">⚠️ {scoreError}</div>
              )}
              {isAdmin && !court.saved && hasValid && (
                <div className="pt-3">
                  <button
                    onClick={() => onSave(ci)}
                    data-score-save=""
                    className="w-full py-2.5 rounded-xl text-sm font-bold bg-sky-600 hover:bg-sky-500 text-white cursor-pointer transition-colors"
                  >
                    Guardar resultado
                  </button>
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

function AllRoundsPlayerView({ t, isAdmin, ls, setLs, onSave, onEdit, onDelete, matchesSearch, useLevels, showLevelsToggle, search, finishedEarly }) {
  const hasPast = (t.rounds || []).length > 0;
  const hasFuture = !finishedEarly && t.precomputedRounds && t.precomputedRounds.length > t.roundNum;

  if (!hasPast && !hasFuture && !t.currentRound?.length) {
    return <div className="text-center text-gray-600 py-8 text-sm">Aún no hay rondas</div>;
  }

  return (
    <div className="space-y-3">
      {(t.rounds || []).map((round, i) => (
        <HistoryRound
          courtNames={t.config.courtNames}
          key={i}
          round={round}
          roundNum={round.num || i + 1}
          matchesSearch={matchesSearch}
          isAdmin={isAdmin}
          useLevels={useLevels}
          showLevelsToggle={showLevelsToggle}
          players={t.players}
          highlightId={search}
          playerView
        />
      ))}
      {t.currentRound?.length > 0 && (
        <FilteredCurrentRound
          t={t}
          isAdmin={isAdmin}
          ls={ls}
          setLs={setLs}
          onSave={onSave}
          onEdit={onEdit}
          onDelete={onDelete}
          matchesSearch={matchesSearch}
          highlightId={search}
          useLevels={useLevels}
          showLevelsToggle={showLevelsToggle}
        />
      )}
      {!finishedEarly && t.precomputedRounds && t.precomputedRounds
        .slice(t.roundNum)
        .map((round, i) => (
          <FutureRound
            manual={t.config.matchmaking === "manual"}
            courtNames={t.config.courtNames}
            key={`future-${t.roundNum + i}`}
            round={round}
            roundNum={t.roundNum + 1 + i}
            matchesSearch={matchesSearch}
            isAdmin={isAdmin}
            useLevels={useLevels}
            showLevelsToggle={showLevelsToggle}
            players={t.players}
            highlightId={search}
            playerView
          />
        ))}
    </div>
  );
}

function CourtsAmericano({ t, isAdmin, canRename, ls, setLs, allSaved, onSave, onNext, onFinish, onEdit, onDelete, matchesSearch, persist, isFinished, isLastRound, showLevelsToggle }) {
  const [renameModal, setRenameModal] = useState(null);
  const [confirmAdvance, setConfirmAdvance] = useState(false);
  const [confirmFinishNow, setConfirmFinishNow] = useState(false);
  const showLevel = t.config.useLevels && isAdmin && showLevelsToggle;
  const isPairs = t.config.mode === "pairs";

  function getLevels(pair) {
    if (!Array.isArray(pair)) return [];
    return pair.map((p) => LEVELS[p.level || 0]);
  }

  // Marcador a la vista de una pista: lo escrito o, al corregir, lo guardado (p. ej. si el acuse de un guardado limpió la casilla)
  function shownScore(ci, side) {
    const typed = ls[`${ci}_${side}`];
    if (typed !== undefined) return typed;
    const c = t.currentRound?.[ci];
    return c?.editing ? String(c[`score${side}`] ?? "") : undefined;
  }

  function hasValidScore(ci) {
    const a = shownScore(ci, "A");
    const b = shownScore(ci, "B");
    return a !== undefined && b !== undefined && a !== "" && b !== "" && !validateGamesScore(a, b);
  }

  function getCurrentName(type, id, field) {
    if (type === "player") return (t.players || []).find(p => p.id === id)?.[field] ?? "";
    return (t.pairs || []).find(p => p.id === id)?.[field] ?? "";
  }

  async function handleRenameConfirm() {
    if (!renameModal) return;
    const { type, id, field, value } = renameModal;
    const trimmed = value.trim();
    if (!trimmed) return;
    try {
      if (type === "player") {
        const renameInArr = (arr) => (arr || []).map(p => p.id === id ? { ...p, name: trimmed } : p);
        const renameCourt = (c) => ({
          ...c,
          pairA: Array.isArray(c.pairA) ? renameInArr(c.pairA) : c.pairA,
          pairB: Array.isArray(c.pairB) ? renameInArr(c.pairB) : c.pairB,
        });
        const renameRound = (round) => ({
          ...round,
          courts: (round.courts || []).map(renameCourt),
          sittingOut: renameInArr(round.sittingOut),
        });
        await persist({
          ...t,
          players: renameInArr(t.players),
          currentRound: (t.currentRound || []).map(renameCourt),
          sittingOut: renameInArr(t.sittingOut),
          rounds: (t.rounds || []).map(renameRound),
          precomputedRounds: t.precomputedRounds ? t.precomputedRounds.map(renameRound) : t.precomputedRounds,
        });
      } else {
        const renameCourt = (c) => ({
          ...c,
          pairA: c.pairA?.id === id ? { ...c.pairA, [field]: trimmed } : c.pairA,
          pairB: c.pairB?.id === id ? { ...c.pairB, [field]: trimmed } : c.pairB,
        });
        const renameRound = (round) => ({
          ...round,
          courts: (round.courts || []).map(renameCourt),
          sittingOut: (round.sittingOut || []).map(p => p.id === id ? { ...p, [field]: trimmed } : p),
        });
        await persist({
          ...t,
          pairs: (t.pairs || []).map(p => p.id === id ? { ...p, [field]: trimmed } : p),
          currentRound: (t.currentRound || []).map(renameCourt),
          sittingOut: (t.sittingOut || []).map(p => p.id === id ? { ...p, [field]: trimmed } : p),
          rounds: (t.rounds || []).map(renameRound),
          precomputedRounds: t.precomputedRounds ? t.precomputedRounds.map(renameRound) : t.precomputedRounds,
        });
      }
      setRenameModal(null);
    } catch (err) {
      console.error("Error al renombrar jugador:", err);
      setRenameModal(prev => prev ? { ...prev, error: "No se pudo guardar el nombre. Intenta de nuevo." } : null);
    }
  }

  function renderEditableName(type, id, field, displayName, lvl, levelPosition, slash = false) {
    return (
      <div key={`${type}-${id}-${field}`} className="leading-snug flex items-center gap-1">
        {levelPosition === "before" && showLevel && lvl && (
          <span className="text-[10px] font-bold rounded-[4px] p-[1px_4px]" style={{ background: lvl.color + "20", color: lvl.color }}>
            {lvl.short}
          </span>
        )}
        <span
          className={`text-sm font-bold text-gray-50${canRename ? " cursor-pointer" : ""}`}
          onClick={() => canRename && setRenameModal({ type, id, field, value: getCurrentName(type, id, field) })}
        >
          {displayName}{slash && "\u00A0/"}
        </span>
        {levelPosition === "after" && showLevel && lvl && (
          <span className="text-[10px] font-bold rounded-[4px] p-[1px_4px]" style={{ background: lvl.color + "20", color: lvl.color }}>
            {lvl.short}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto">
      {t.sittingOut?.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 bg-yellow-400/10 border border-yellow-400/20 rounded-xl text-sm mb-3">
          <span>⏳</span>
          <span className="text-yellow-400 font-semibold shrink-0">{t.sittingOut.length > 1 ? "Descansan" : "Descansa"}:</span>
          <span className="text-gray-400">
            {t.sittingOut.map((p) => p.name || `${p.p1} / ${p.p2}`).join(" · ")}
          </span>
        </div>
      )}

      {(t.currentRound || []).map((rawCourt, ci) => {
        const court = isAdmin ? adminCourtView(rawCourt) : rawCourt;
        if (!matchesSearch(court)) return null;
        const scoreA = parseInt(court.scoreA);
        const scoreB = parseInt(court.scoreB);
        const levelsA = getLevels(court.pairA);
        const levelsB = getLevels(court.pairB);

        return (
          <MatchShell key={ci} label={courtLabel(t.config.courtNames, ci, true)} accentColor={ACCENT} saved={court.saved} onEdit={court.saved && isAdmin ? () => onEdit(ci) : undefined}>
            <div className="grid grid-cols-[1fr_auto_1fr] gap-[10px] px-4 py-4">
              {/* Equipo A */}
              <div className="flex flex-col items-end self-center">
                {!isPairs
                  ? (court.pairA || []).map((player, i, arr) => renderEditableName("player", player.id, "name", player.name, levelsA[i], "before", i < arr.length - 1))
                  : isAdmin
                    ? ["p1", "p2"].map((f, i) => renderEditableName("pair", court.pairA.id, f, court.pairA[f], null, "before", i === 0))
                    : <PairNames pair={court.pairA} align="right" />
                }
              </div>

              {/* Score */}
              <div className="flex items-center gap-1.5 self-center">
                {court.saved ? (
                  <>
                    <ScoreBox value={court.scoreA} won={scoreA > scoreB} onClick={isAdmin ? () => onEdit(ci) : undefined} />
                    <span className="text-gray-600 font-black text-lg">–</span>
                    <ScoreBox value={court.scoreB} won={scoreB > scoreA} onClick={isAdmin ? () => onEdit(ci) : undefined} />
                  </>
                ) : isAdmin ? (
                  <>
                    <ScoreInput accentColor={ACCENT} value={shownScore(ci, "A") ?? ""} onChange={(v) => setLs((prev) => ({ ...prev, [`${ci}_A`]: v }))} />
                    <span className="text-gray-600 font-black text-lg">–</span>
                    <ScoreInput accentColor={ACCENT} value={shownScore(ci, "B") ?? ""} onChange={(v) => setLs((prev) => ({ ...prev, [`${ci}_B`]: v }))} />
                  </>
                ) : (
                  <span className="text-gray-600 font-black text-lg">–</span>
                )}
              </div>

              {/* Equipo B */}
              <div className="flex flex-col items-start self-center">
                {!isPairs
                  ? (court.pairB || []).map((player, i, arr) => renderEditableName("player", player.id, "name", player.name, levelsB[i], "after", i < arr.length - 1))
                  : isAdmin
                    ? ["p1", "p2"].map((f, i) => renderEditableName("pair", court.pairB.id, f, court.pairB[f], null, "after", i === 0))
                    : <PairNames pair={court.pairB} align="left" />
                }
              </div>
            </div>

            {isAdmin && !court.saved && validateGamesScore(shownScore(ci, "A"), shownScore(ci, "B")) && (
              <div data-testid="score-error" className="px-4 pb-3 text-center text-[12px] text-amber-400 font-bold">
                ⚠️ {validateGamesScore(shownScore(ci, "A"), shownScore(ci, "B"))}
              </div>
            )}
            {isAdmin && !court.saved && (
              <MatchActions
                isEditing={!!court.editing}
                canSave={hasValidScore(ci)}
                onSave={() => onSave(ci)}
                onCancel={() => onSave(ci, true)}
                onDelete={onDelete ? () => onDelete(ci) : undefined}
                accentColor={ACCENT}
              />
            )}
          </MatchShell>
        );
      })}

      {allSaved && isAdmin && (
        <button
          onClick={isFinished ? undefined : () => setConfirmAdvance(true)}
          disabled={isFinished}
          className="w-full py-4 rounded-2xl font-black text-base text-white mt-2"
          style={{ background: isFinished ? "#374151" : "#059669", cursor: isFinished ? "not-allowed" : "pointer" }}
        >
          {isFinished ? "🏁 Torneo Finalizado" : isLastRound ? "Finalizar Torneo ✓" : "Siguiente Ronda ➔"}
        </button>
      )}
      {allSaved && isAdmin && !isFinished && !isLastRound && canFinishAnyRound(t) && (
        <button
          type="button"
          data-testid="btn-finalizar-ahora"
          onClick={() => setConfirmFinishNow(true)}
          className="w-full py-3 rounded-2xl font-bold text-sm text-gray-300 bg-[#1f2937] border border-gray-700 cursor-pointer"
        >
          🏁 Finalizar torneo ahora
        </button>
      )}
      {confirmFinishNow && (
        <SimpleModal
          icon="🏁"
          message={finishNowMessage(t)}
          confirmLabel="Finalizar"
          danger={false}
          onClose={() => setConfirmFinishNow(false)}
          onConfirm={() => {
            setConfirmFinishNow(false);
            onFinish();
          }}
        />
      )}
      {!isAdmin && !allSaved && (
        <div className="text-center text-gray-600 py-5 text-sm">
          👀 Modo vista · Esperando resultados
        </div>
      )}
      {confirmAdvance && (
        <SimpleModal
          icon={isLastRound ? "🏁" : "➔"}
          message={
            isLastRound
              ? finishNowMessage(t)
              : "Al pasar a la siguiente ronda los resultados de esta ronda se cierran y ya no se podrán modificar. ¿Continuar?"
          }
          confirmLabel={isLastRound ? "Finalizar" : "Siguiente ronda"}
          danger={false}
          onClose={() => setConfirmAdvance(false)}
          onConfirm={() => {
            setConfirmAdvance(false);
            if (isLastRound) onFinish();
            else onNext();
          }}
        />
      )}
      {renameModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 px-4" onClick={() => setRenameModal(null)}>
          <div className="bg-[#1e293b] rounded-2xl border border-[#334155] p-6 w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <h3 className="text-gray-50 font-bold text-base mb-4">Cambiar nombre</h3>
            <input
              autoFocus
              value={renameModal.value}
              onChange={e => setRenameModal(prev => ({ ...prev, value: e.target.value }))}
              onKeyDown={e => { if (e.key === "Enter") handleRenameConfirm(); if (e.key === "Escape") setRenameModal(null); }}
              className="w-full bg-[#0f172a] border border-[#334155] rounded-lg px-3 py-2 text-gray-50 text-sm font-bold outline-none focus:border-[#38bdf8] mb-3"
            />
            {renameModal.error && (
              <p className="text-xs text-red-400 mb-3">{renameModal.error}</p>
            )}
            <p className="text-xs text-amber-400/80 mb-5">
              Este cambio se reflejará en todas las rondas y tablas del torneo.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setRenameModal(null)}
                className="flex-1 py-2 rounded-lg border border-[#334155] text-gray-400 text-sm font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                onClick={handleRenameConfirm}
                className="flex-1 py-2 rounded-lg bg-[#38bdf8] text-[#0f172a] text-sm font-black cursor-pointer"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {isAdmin && !isFinished && (
        <CourtNamesEditor
          courts={t.config.courts}
          courtNames={t.config.courtNames}
          onSave={(courtNames) => persist({ ...t, config: { ...t.config, courtNames } })}
        />
      )}
    </div>
  );
}

function HistoryRound({ courtNames, round, roundNum, matchesSearch, isAdmin, useLevels, showLevelsToggle, players, highlightId, playerView }) {
  const playersDict = useMemo(() => {
    const dict = {};
    players?.forEach(p => { dict[p.id] = p; });
    return dict;
  }, [players]);
  if (!round) return null;
  const showLevel = useLevels && isAdmin && showLevelsToggle;
  const renderPairName = (pair) => {
    if (Array.isArray(pair)) {
      return pair.map((p, i) => {
        const currentPlayer = playersDict[p.id] || p;
        const lvl = LEVELS[currentPlayer.level || 0];
        const isHighlighted = highlightId && String(p.id) === String(highlightId);
        return (
          <span key={p.id} className={isHighlighted ? "font-black text-sky-300" : undefined}>
            {i > 0 && <span className="text-[#94a3b8]"> / </span>}
            {p.name}
            {showLevel && (
              <span className="inline-block text-[10px] font-bold rounded p-px px-1 ml-1" style={{ background: lvl.color + "20", color: lvl.color }}>
                {lvl.short}
              </span>
            )}
          </span>
        );
      });
    }
    const isHighlighted = highlightId && String(pair?.id) === String(highlightId);
    return <span className={isHighlighted ? "font-black text-sky-300" : undefined}>{pair?.p1} / {pair?.p2}</span>;
  };
  const visibleCourts = (round.courts || [])
    .map((court, i) => ({ court, i }))
    .filter(({ court }) => matchesSearch(court));

  const courtContent = visibleCourts.map(({ court, i }) => {
    const a = parseInt(court.scoreA), b = parseInt(court.scoreB);
    const wonA = !isNaN(a) && !isNaN(b) && a > b;
    const wonB = !isNaN(a) && !isNaN(b) && b > a;
    if (playerView) {
      return (
        <div key={i} className="px-4 py-4 border-t border-gray-800 first:border-0">
          <div className="text-xs font-bold text-gray-500 tracking-widest mb-3">{courtLabel(courtNames, i, true)}</div>
          <div className="grid grid-cols-[1fr_auto_1fr] gap-2.5">
            <div className="flex flex-col items-end self-center">
              <div className={`font-bold text-[14px] text-right ${wonA ? "text-[#4ade80]" : "text-[#f1f5f9]"}`}>
                {renderPairName(court.pairA)}{wonA && <span className="ml-1.5">🏆</span>}
              </div>
            </div>
            <div className="flex items-center gap-1.5 self-center">
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-xl font-black ${wonA ? "bg-green-500/10 border border-green-500/40 text-green-400" : "bg-gray-800 border border-gray-600 text-gray-400"}`}>
                {court.scoreA}
              </div>
              <span className="text-gray-600 font-black text-lg">-</span>
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-xl font-black ${wonB ? "bg-green-500/10 border border-green-500/40 text-green-400" : "bg-gray-800 border border-gray-600 text-gray-400"}`}>
                {court.scoreB}
              </div>
            </div>
            <div className="flex flex-col items-start self-center">
              <div className={`font-bold text-[14px] ${wonB ? "text-[#4ade80]" : "text-[#f1f5f9]"}`}>
                {wonB && <span className="mr-1.5">🏆</span>}{renderPairName(court.pairB)}
              </div>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div key={i} className="bg-[#1e293b] rounded-xl p-4 border-l-4 border-[#334155]">
        <div className="text-[13px] text-[#94a3b8] font-bold mb-3">{courtLabel(courtNames, i)}</div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex-1 text-right">
            <div className={`font-bold text-[14px] ${wonA ? "text-[#4ade80]" : "text-[#f1f5f9]"}`}>
              {renderPairName(court.pairA)}{wonA && <span className="ml-1.5">🏆</span>}
            </div>
          </div>
          <div className="bg-[#0f172a] py-2 px-3.5 rounded-lg text-2xl font-black text-[#f1f5f9]">
            {court.scoreA}-{court.scoreB}
          </div>
          <div className="flex-1 text-left">
            <div className={`font-bold text-[14px] ${wonB ? "text-[#4ade80]" : "text-[#f1f5f9]"}`}>
              {wonB && <span className="mr-1.5">🏆</span>}{renderPairName(court.pairB)}
            </div>
          </div>
        </div>
      </div>
    );
  });

  if (playerView) {
    return (
      <div className="bg-[#1f2937] rounded-2xl border border-gray-700 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-gray-700 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 tracking-widest">RONDA {roundNum}</span>
          <span className="text-xs text-green-400 font-semibold">✓ completada</span>
        </div>
        {visibleCourts.length === 0 ? (
          <div className="px-4 py-3 flex items-center gap-2 text-sm bg-yellow-400/10">
            <span className="text-yellow-400 font-semibold">⏳ Descansó esta ronda</span>
          </div>
        ) : courtContent}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {round.sittingOut?.length > 0 && (
        <div className="bg-[#fbbf2422] border border-[#fbbf2455] text-[#fbbf24] p-3 rounded-lg text-sm">
          <span className="font-bold">⏳ {round.sittingOut.length > 1 ? "Descansaron" : "Descansó"}: </span>
          <span className="font-medium">{round.sittingOut.map((p) => p.name || `${p.p1} / ${p.p2}`).join(" · ")}</span>
        </div>
      )}
      {courtContent}
    </div>
  );
}

function FutureRound({ manual, courtNames, round, roundNum, matchesSearch, isAdmin, useLevels, showLevelsToggle, players, highlightId, playerView }) {
  const playersDict = useMemo(() => {
    const dict = {};
    players?.forEach(p => { dict[p.id] = p; });
    return dict;
  }, [players]);
  if (!round) return null;
  const showLevel = useLevels && isAdmin && showLevelsToggle;

  function renderPair(pair) {
    if (!pair) return null;
    if (Array.isArray(pair)) {
      return pair.map((p, i, arr) => {
        const currentPlayer = playersDict[p.id] || p;
        const lvl = LEVELS[currentPlayer.level || 0];
        const isHighlighted = highlightId && String(p.id) === String(highlightId);
        return (
          <span key={p.id} className="flex items-center gap-1 leading-snug">
            <span className={`text-sm font-bold ${isHighlighted ? "font-black text-sky-300" : "text-gray-50"}`}>{p.name}{i < arr.length - 1 && "\u00A0/"}</span>
            {showLevel && currentPlayer.level > 0 && lvl && (
              <span className="text-[10px] font-bold rounded p-px px-1" style={{ background: lvl.color + "20", color: lvl.color }}>
                {lvl.short}
              </span>
            )}
          </span>
        );
      });
    }
    const isHighlighted = highlightId && String(pair?.id) === String(highlightId);
    return <span className={`text-sm font-bold ${isHighlighted ? "font-black text-sky-300" : "text-gray-50"}`}>{`${pair.p1} / ${pair.p2}`}</span>;
  }

  const visibleCourts = (round.courts || [])
    .map((court, i) => ({ court, i }))
    .filter(({ court }) => matchesSearch(court));

  const courtItems = visibleCourts.map(({ court, i }) => {
    const courtBody = (
      <div className="grid grid-cols-[1fr_auto_1fr] gap-2.5">
        <div className="flex flex-col items-end self-center">{renderPair(court.pairA)}</div>
        <div className="flex items-center gap-1.5 self-center">
          <div className="w-11 h-11 rounded-xl bg-[#111827] border border-gray-800 flex items-center justify-center text-xl font-black text-gray-700">–</div>
          <span className="text-gray-700 font-black text-lg">-</span>
          <div className="w-11 h-11 rounded-xl bg-[#111827] border border-gray-800 flex items-center justify-center text-xl font-black text-gray-700">–</div>
        </div>
        <div className="flex flex-col items-start self-center">{renderPair(court.pairB)}</div>
      </div>
    );
    if (playerView) {
      return (
        <div key={i} className="px-4 py-4 border-t border-gray-800 first:border-0">
          <div className="text-xs font-bold text-gray-500 tracking-widest mb-3">{courtLabel(courtNames, i, true)}</div>
          {courtBody}
        </div>
      );
    }
    return (
      <div key={i} className="bg-[#1f2937] rounded-2xl border border-gray-700 overflow-hidden mb-3 opacity-70">
        <div className="flex items-center px-4 py-2.5 border-b border-gray-700">
          <span className="text-xs font-bold text-gray-600 tracking-widest">{courtLabel(courtNames, i, true)}</span>
        </div>
        <div className="px-4 py-4">{courtBody}</div>
      </div>
    );
  });

  if (playerView) {
    return (
      <div className="bg-[#1f2937] rounded-2xl border border-gray-700 overflow-hidden opacity-70">
        <div className="px-4 py-2.5 border-b border-gray-700 flex items-center justify-between">
          <span className="text-xs font-bold text-gray-500 tracking-widest">RONDA {roundNum}</span>
          <span className="text-xs text-gray-600 font-semibold">📅 próxima</span>
        </div>
        {visibleCourts.length === 0 ? (
          <div className="px-4 py-3 flex items-center gap-2 text-sm bg-yellow-400/10">
            <span className="text-yellow-400 font-semibold">⏳ Descansará esta ronda</span>
          </div>
        ) : courtItems}
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto">
      {round.sittingOut?.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 bg-yellow-400/10 border border-yellow-400/20 rounded-xl text-sm mb-3">
          <span>⏳</span>
          <span className="text-yellow-400 font-semibold shrink-0">{round.sittingOut.length > 1 ? "Descansarán" : "Descansará"}:</span>
          <span className="text-gray-400">{round.sittingOut.map((p) => p.name || `${p.p1} / ${p.p2}`).join(" · ")}</span>
        </div>
      )}
      <div className="mb-3">
        <span className="text-xs font-bold text-gray-600 bg-[#1e293b] border border-gray-800 rounded-md px-2 py-0.5">
          {manual ? "📅 Emparejamientos armados por el organizador" : "📅 Emparejamientos tentativos"}
        </span>
      </div>
      {courtItems}
    </div>
  );
}

function WarningsBanner({ warnings, manual }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-2 rounded-xl border border-amber-500/30 bg-amber-500/10 overflow-hidden">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 text-left"
      >
        <div className="flex items-center gap-2">
          <span className="text-amber-400 text-sm font-bold">{manual ? "⚠️ Avisos del armado" : "⚠️ Avisos del sorteo"}</span>
          <span className="text-xs text-amber-500/80 bg-amber-500/20 px-2 py-0.5 rounded-full font-semibold">
            {warnings.length}
          </span>
        </div>
        <span className="text-amber-500/60 text-xs font-bold">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="px-4 pb-3 flex flex-col gap-1.5">
          {warnings.map((w, i) => (
            <div key={i} className="text-xs text-amber-200/80 bg-amber-500/5 rounded-lg px-3 py-2">
              {w.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EarlyFinishNotice({ shortfall, behind = [] }) {
  if (!shortfall) return null;
  return (
    <div data-testid="aviso-finalizado-antes" className="mb-4 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[13px] font-semibold">
      ⚠️ Torneo finalizado antes de tiempo: se jugaron {shortfall.played} de {shortfall.total} rondas. La clasificación cuenta solo las rondas jugadas.{behind.length > 0 && ` Jugaron menos partidos que el resto: ${behind.join(", ")}.`}
    </div>
  );
}

function StandingsAmericano({ rows, rounds, podium, finished, early, behind, roundNum, useLevels, isAdmin, showLevelsToggle, setShowLevelsToggle, labels }) {
  return (
    <>
    {podium?.champion && <PodiumCard podium={podium} hasThird={!!podium.third} finished />}
    <EarlyFinishNotice shortfall={early} behind={behind} />
    <div className="bg-[#0f172a] rounded-xl overflow-hidden mb-4">
      <div className="pt-3.5 px-4 pb-1 flex items-center justify-between">
        <div className="font-extrabold text-[15px] text-[#f1f5f9]">{standingsTitle(roundNum, finished)}</div>
        {isAdmin && useLevels && (
          <button
            onClick={() => setShowLevelsToggle(v => !v)}
            className={`bg-transparent border-0 cursor-pointer flex items-center gap-1.5 text-xs font-semibold ${showLevelsToggle ? "text-[#38bdf8]" : "text-[#475569]"}`}
          >
            <span className="text-base">{showLevelsToggle ? "👁️" : "🙈"}</span>
            {showLevelsToggle ? "Ocultar niveles" : "Mostrar niveles"}
          </button>
        )}
      </div>
      <div className="text-[11px] text-[#475569] px-4 pb-2.5">
        1º PTS (1 por partido ganado) · 2º Diferencia ({labels.diff}) · 3º {labels.plus} a favor · {labels.minus} en contra · PJ partidos jugados
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="bg-[#0a1120]">
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">#</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-left">Jugador</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">PJ</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">PTS</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">{labels.plus}</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">{labels.minus}</th>
            <th className="py-2 px-2.5 text-[11px] font-bold text-[#475569] uppercase tracking-[0.05em] text-center">{labels.diff}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => {
            const d = p.gf - p.gc;
            const medal = !hasStandingsData(rows) ? null : i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : null;
            return (
              <tr key={p.id} className={`${i % 2 === 0 ? "bg-[#1e293b]" : "bg-[#172033]"} border-b border-[#1e293b]`}>
                <td className="py-2.5 px-2.5 text-center">{medal || <span className="text-[#64748b] text-[13px]">{i + 1}</span>}</td>
                <td className="py-2.5 px-3 text-[13px] font-semibold text-[#f1f5f9]">
                  {p.name || `${p.p1} / ${p.p2}`}
                  {p.name && useLevels && isAdmin && showLevelsToggle && <PTag p={p} />}
                </td>
                <td className="py-2.5 px-2.5 text-center text-[#94a3b8] text-[13px]">{americanoMatchesPlayed(p.id, rounds)}</td>
                <td className="py-2.5 px-2.5 text-center text-[#38bdf8] font-extrabold text-[14px]">{p.pts}</td>
                <td className="py-2.5 px-2.5 text-center text-[#94a3b8] text-[13px]">{p.gf}</td>
                <td className="py-2.5 px-2.5 text-center text-[#94a3b8] text-[13px]">{p.gc}</td>
                <td className={`py-2.5 px-2.5 text-center text-[13px] font-bold ${d > 0 ? "text-[#4ade80]" : d < 0 ? "text-[#f87171]" : "text-[#64748b]"}`}>
                  {d > 0 ? `+${d}` : d}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
