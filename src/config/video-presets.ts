export type VideoQualityPresetId =
  | "xbrz"
  | "sharp"
  | "crt"
  | "bilinear"
  | "pixel";

export interface VideoQualityPreset {
  id: VideoQualityPresetId;
  label: string;
  shortLabel: string;
  description: string;
  shader?: string;
  smooth: boolean;
  pixelatedCanvas: boolean;
}

export const VIDEO_QUALITY_PRESETS: VideoQualityPreset[] = [
  {
    id: "xbrz",
    label: "🎨 HD 업스케일 (xBRZ)",
    shortLabel: "HD 업스케일",
    description: "도트 계단 현상을 부드러운 고해상도 그래픽으로 보정 (추천)",
    shader: "xbrz/xbrz-freescale",
    smooth: false,
    pixelatedCanvas: false,
  },
  {
    id: "sharp",
    label: "✨ 선명한 도트 (Sharp)",
    shortLabel: "선명한 도트",
    description: "픽셀 일렁임 없이 선명하고 균일한 도트 화질",
    shader: "interpolation/sharp-bilinear",
    smooth: false,
    pixelatedCanvas: false,
  },
  {
    id: "crt",
    label: "📺 리얼 CRT 브라운관",
    shortLabel: "리얼 CRT",
    description: "WebGL 오락실 브라운관 스캔라인 및 색감 효과",
    shader: "crt/crt-easymode",
    smooth: false,
    pixelatedCanvas: false,
  },
  {
    id: "bilinear",
    label: "💧 부드러운 필터",
    shortLabel: "부드럽게",
    description: "가벼운 바이리니어 필터링 (저사양 기기 권장)",
    smooth: true,
    pixelatedCanvas: false,
  },
  {
    id: "pixel",
    label: "👾 원본 픽셀",
    shortLabel: "원본 도트",
    description: "필터 없는 순정 최근접 픽셀 확대",
    smooth: false,
    pixelatedCanvas: true,
  },
];

export const VIDEO_QUALITY_PRESET_MAP: Record<
  VideoQualityPresetId,
  VideoQualityPreset
> = {
  xbrz: VIDEO_QUALITY_PRESETS[0],
  sharp: VIDEO_QUALITY_PRESETS[1],
  crt: VIDEO_QUALITY_PRESETS[2],
  bilinear: VIDEO_QUALITY_PRESETS[3],
  pixel: VIDEO_QUALITY_PRESETS[4],
};

const VIDEO_PRESET_STORAGE_KEY = "web-mame-video-preset";

export function loadVideoQualityPreset(): VideoQualityPresetId {
  try {
    const raw = window.localStorage.getItem(VIDEO_PRESET_STORAGE_KEY);
    if (raw && raw in VIDEO_QUALITY_PRESET_MAP) {
      return raw as VideoQualityPresetId;
    }
  } catch {
    // Ignore storage errors
  }
  return "xbrz";
}

export function saveVideoQualityPreset(id: VideoQualityPresetId): void {
  try {
    window.localStorage.setItem(VIDEO_PRESET_STORAGE_KEY, id);
  } catch {
    // Ignore storage errors
  }
}
