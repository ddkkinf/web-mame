import type { ArcadeButtonId } from "../components/ArcadeTouchControls";

export interface ArcadeCheatEntry {
  id: string;
  name: string;
  badge: string;
  effect: string;
  timingHint: string;
  stepsLabel: string[];
  /** Internal RetroPad button sequence (b = Button 1 / Bubble, a = Button 2 / Jump) */
  sequence: ArcadeButtonId[];
}

export const ARCADE_CHEATS_BY_ROM: Record<string, ArcadeCheatEntry[]> = {
  bublbobl: [
    {
      id: "bublbobl-powerup",
      name: "파워업 (POWER UP!)",
      badge: "추천",
      effect: "신발(이속) + 파란/노란 사탕(연사·사거리) 영구 장착 (죽어도 유지)",
      timingHint: "타이틀 화면(코인 넣기 전)에서 입력",
      stepsLabel: ["←", "점프", "←", "1P", "←", "버블", "←", "1P"],
      sequence: ["left", "a", "left", "start", "left", "b", "left", "start"],
    },
    {
      id: "bublbobl-original",
      name: "오리지널 게임 (비밀의 문)",
      badge: "비밀방",
      effect: "죽거나 이어하기 해도 20·30·40층 보물방 문이 항상 열림",
      timingHint: "타이틀 화면(코인 넣기 전)에서 입력",
      stepsLabel: ["버블", "점프", "버블", "점프", "버블", "점프", "→", "1P"],
      sequence: ["b", "a", "b", "a", "b", "a", "right", "start"],
    },
    {
      id: "bublbobl-super",
      name: "슈퍼 버블보블 (SUPER)",
      badge: "고난도",
      effect: "적 배치가 강화된 슈퍼 모드 활성화 (진엔딩 조건)",
      timingHint: "타이틀 화면(코인 넣기 전)에서 입력",
      stepsLabel: ["1P", "점프", "버블", "←", "→", "점프", "1P", "→"],
      sequence: ["start", "a", "b", "left", "right", "a", "start", "right"],
    },
  ],
};

export function lookupArcadeCheats(romShortName: string): ArcadeCheatEntry[] {
  const key = romShortName.toLowerCase();
  if (ARCADE_CHEATS_BY_ROM[key]) return ARCADE_CHEATS_BY_ROM[key];
  // Match common Bubble Bobble clones (bublboblr, bublboblu, bub68705, etc.)
  if (key.startsWith("bublbobl") || key.startsWith("bub68705")) {
    return ARCADE_CHEATS_BY_ROM.bublbobl;
  }
  return [];
}
