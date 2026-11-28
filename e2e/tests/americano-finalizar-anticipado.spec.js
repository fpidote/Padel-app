/**
 * Americano con rondas fijas: el organizador puede finalizar antes de la última ronda (con la ronda
 * en curso guardada). Se avisa de las rondas no jugadas y no se enseñan como futuras.
 */
import { test, expect } from "@playwright/test";
import { seedTournament, deleteTournament, getTournamentData, getTestToken } from "../helpers/seed.js";

const CODE = "AMEANTICIP";

const players = [
  { id: 0, name: "Alice", level: 2, pts: 1, gf: 10, gc: 8 },
  { id: 1, name: "Bob", level: 1, pts: 1, gf: 10, gc: 8 },
  { id: 2, name: "Carol", level: 2, pts: 0, gf: 8, gc: 10 },
  { id: 3, name: "Dave", level: 1, pts: 0, gf: 8, gc: 10 },
];
const done = { pairA: [players[0], players[1]], pairB: [players[2], players[3]], scoreA: "10", scoreB: "8", saved: true };
const template = { pairA: [players[0], players[1]], pairB: [players[2], players[3]], scoreA: "", scoreB: "", saved: false };

// Torneo de 4 rondas precalculadas, jugando la ronda `roundNum` con la pista en el estado dado
function tournament({ roundNum, court = done, status = "playing", rounds, extra = {} }) {
  return {
    ...extra,
    status,
    roundNum,
    players,
    currentRound: status === "finished" ? [] : [court],
    sittingOut: [],
    precomputedRounds: [1, 2, 3, 4].map(() => ({ courts: [template], sittingOut: [] })),
    rounds: rounds ?? Array.from({ length: roundNum - 1 }, (_, i) => ({ num: i + 1, courts: [done], sittingOut: [] })),
    partnerHistory: {},
    sitOutHistory: {},
    config: { name: "Test 4 rondas", courts: 1, matchmaking: "americano", mode: "individual", scoringSystem: "timed", matchMinutes: 10, maxRounds: 4, useLevels: true, goldenPoint: true },
  };
}

async function entrarComoOrganizador(page) {
  await page.goto(`/torneo/${CODE}`);
  await page.evaluate(async (t) => { await window.__e2eSignIn(t); }, await getTestToken());
}

test.beforeEach(async () => { await deleteTournament(CODE).catch(() => {}); });
test.afterEach(async () => { await deleteTournament(CODE).catch(() => {}); });

test("en la ronda 2 de 4 se puede finalizar con aviso y no quedan rondas futuras", async ({ page }) => {
  await seedTournament(CODE, tournament({ roundNum: 2 }));
  await entrarComoOrganizador(page);

  await expect(page.getByRole("button", { name: /Siguiente Ronda/ })).toBeVisible({ timeout: 8000 });
  await page.getByTestId("btn-finalizar-ahora").click();
  const modal = page.locator(".fixed.inset-0");
  await expect(modal.getByText(/Solo se han jugado 2 de 4 rondas/)).toBeVisible();
  await modal.getByRole("button", { name: "Finalizar", exact: true }).click();

  await expect.poll(async () => (await getTournamentData(CODE)).status, { timeout: 8000 }).toBe("finished");
  expect((await getTournamentData(CODE)).rounds.length).toBe(2);
  await expect(page.getByText("🏁 Torneo finalizado · 2 de 4 rondas").first()).toBeVisible();
  await expect(page.getByTestId("aviso-finalizado-antes")).toBeVisible();
  await expect(page.getByTestId("btn-finalizar-ahora")).toHaveCount(0);

  // Historial: solo R1 y R2, sin R3/R4 como rondas futuras
  await page.getByRole("button", { name: /Historial/ }).click();
  await expect(page.getByText("RONDA 3")).toHaveCount(0);
  await expect(page.getByText("RONDA 4")).toHaveCount(0);
});

test("el espectador ve el torneo finalizado antes de tiempo, con el aviso y sin botones", async ({ page }) => {
  await seedTournament(CODE, tournament({ roundNum: 3, status: "finished" }));
  await page.goto(`/torneo/${CODE}`);
  await expect(page.getByText("🏁 Torneo finalizado · 2 de 4 rondas").first()).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId("aviso-finalizado-antes")).toBeVisible();
  await expect(page.getByTestId("btn-finalizar-ahora")).toHaveCount(0);
  // Vista filtrada por jugador: tampoco rondas futuras
  await page.locator("select").first().selectOption("0");
  await expect(page.getByText("RONDA 3")).toHaveCount(0);
  await expect(page.getByText("RONDA 4")).toHaveCount(0);
});

test("en la ronda 1 no se ofrece finalizar", async ({ page }) => {
  await seedTournament(CODE, tournament({ roundNum: 1 }));
  await entrarComoOrganizador(page);
  await expect(page.getByRole("button", { name: /Siguiente Ronda/ })).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId("btn-finalizar-ahora")).toHaveCount(0);
});

test("en la última ronda solo está Finalizar Torneo", async ({ page }) => {
  await seedTournament(CODE, tournament({ roundNum: 4 }));
  await entrarComoOrganizador(page);
  await expect(page.getByRole("button", { name: /Finalizar Torneo/ })).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId("btn-finalizar-ahora")).toHaveCount(0);
});

test("con una pista en corrección no se ofrece avanzar ni finalizar", async ({ page }) => {
  await seedTournament(CODE, tournament({ roundNum: 2, court: { ...done, editing: true } }));
  await entrarComoOrganizador(page);
  await expect(page.getByText(/Ronda 2 de 4/).first()).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole("button", { name: /Siguiente Ronda/ })).toHaveCount(0);
  await expect(page.getByTestId("btn-finalizar-ahora")).toHaveCount(0);
});

test("al finalizar antes se ocultan los avisos del sorteo de rondas no jugadas y Reglas lo cuenta bien", async ({ page }) => {
  const roundWarnings = [
    { round: 1, constraint: "court_repeat", message: "Ronda 1: aviso viejo" },
    { round: 4, constraint: "court_repeat", message: "Ronda 4: aviso de ronda no jugada" },
  ];
  await seedTournament(CODE, tournament({ roundNum: 3, status: "finished", extra: { roundWarnings } }));
  await entrarComoOrganizador(page);
  await page.getByText("Avisos del sorteo").click();
  await expect(page.getByText("Ronda 1: aviso viejo")).toBeVisible({ timeout: 8000 });
  await expect(page.getByText("Ronda 4: aviso de ronda no jugada")).toHaveCount(0);
  await page.getByRole("button", { name: /Reglas/ }).click();
  await expect(page.getByText("Se previeron 4 rondas y el torneo se finalizó antes de tiempo, tras jugar 2.")).toBeVisible();
});

test("con descansos desiguales el aviso nombra a quien jugó menos partidos", async ({ page }) => {
  const eve = { id: 4, name: "Eve", level: 1, pts: 0, gf: 0, gc: 0 };
  // Eve descansó en la ronda 1 y juega la 2 (en la 1 jugaron Alice, Bob, Carol y Dave)
  const jugando = { ...done, pairB: [players[2], eve] };
  await seedTournament(CODE, tournament({ roundNum: 2, court: jugando, extra: { players: [...players, eve] } }));
  await entrarComoOrganizador(page);
  await page.getByTestId("btn-finalizar-ahora").click();
  await expect(page.locator(".fixed.inset-0").getByText(/Jugaron menos partidos que el resto: (Dave|Eve)/)).toBeVisible({ timeout: 8000 });
  await page.locator(".fixed.inset-0").getByRole("button", { name: "Finalizar", exact: true }).click();
  await expect(page.getByTestId("aviso-finalizado-antes")).toContainText("Jugaron menos partidos que el resto:", { timeout: 8000 });
});
