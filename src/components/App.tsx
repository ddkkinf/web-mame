import { useState } from "preact/hooks";
import type { ArcadeCoreId } from "../config/arcade-db";
import type { LaunchArcadeSession } from "../sources";
import { Game } from "./Game";
import { Launcher } from "./Launcher";

const CORE_OVERRIDES_KEY = "web-mame-core-overrides";

function persistCoreOverride(gameId: string, core: ArcadeCoreId): void {
  try {
    const raw = window.localStorage.getItem(CORE_OVERRIDES_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    parsed[gameId] = core;
    window.localStorage.setItem(CORE_OVERRIDES_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore
  }
}

export function App() {
  const [selectedSession, setSelectedSession] =
    useState<LaunchArcadeSession | null>(null);

  return (
    <div class="app-root">
      {selectedSession ? (
        <Game
          game={selectedSession.game}
          source={selectedSession.source}
          onCoreChanged={(core) =>
            persistCoreOverride(selectedSession.game.id, core)
          }
          onExit={() => setSelectedSession(null)}
        />
      ) : (
        <Launcher onSelectGame={setSelectedSession} />
      )}
    </div>
  );
}
