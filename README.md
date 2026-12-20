# Web MAME Player

웹 브라우저에서 실행되는 로컬·클라우드 연동형 클래식 오락실(MAME / FinalBurn Neo) 게임 플레이어 및 런처입니다.  
`Nostalgist.js (RetroArch WebAssembly)` 기반으로 동작하며, **ROM과 BIOS 파일은 레포지토리나 서버에 포함하지 않고 오직 사용자의 로컬 폴더 또는 본인 Google Drive에서만 직접 읽고 저장**합니다.

## ✨ 주요 기능
- **멀티 아케이드 코어 지원**:
  - **FinalBurn Neo (`fbneo`)**: 캡콤(CPS1/2/3), 네오지오(SNK), 사이쿄, 케이브, 코나미 등 80~90년대 대표 오락실 게임
  - **MAME 2003-Plus (`mame2003_plus`) / MAME 2003 (`mame2003`)**: 고전 80년대 아케이드 및 MAME 0.78 롬셋
  - **FB Alpha 2012 NeoGeo (`fbalpha2012_neogeo`)**: 네오지오 전용 초경량 코어
- **로컬 폴더 / Google Drive / 드래그 앤 드롭 실행**:
  - **로컬 개발 서버 (`~/games/mame`)**: `npm run dev` 실행 시 `~/games/mame` 자동 스캔, 세이브 슬롯/NVRAM/커버 자동 저장
  - **브라우저 로컬 폴더 모드**: GitHub Pages 정적 배포에서도 Chrome/Edge File System Access API로 내 컴퓨터의 ROM 폴더를 직접 연결
  - **Google Drive 모드**: 본인 드라이브의 `Web-MAME/` 폴더에서 ROM·BIOS를 IndexedDB로 캐시하고 세이브 슬롯·NVRAM·커버 동기화
  - **드래그 앤 드롭**: 브라우저 창에 `.zip` ROM(과 `neogeo.zip` 등 BIOS)을 끌어다 놓아 즉시 실행
- **BIOS 자동 감지 & 한글 게임 DB**:
  - `neogeo.zip`, `qsound.zip`, `pgm.zip` 등 주요 아케이드 BIOS를 자동 감지해 게임 목록에서 분리하고 실행 시 자동 마운트
  - `mslug.zip`, `sf2ce.zip`, `bublbobl.zip`, `dino.zip`, `kof98.zip`, `s1945ii.zip` 등 100종 이상의 대표 오락실 ROM 한글 제목·장르·출시년도·추천 코어 자동 매핑
- **아케이드 편의 기능**:
  - 3슬롯 즉시 저장/불러오기(썸네일 포함, 단축키 `F5`/`F8`) + NVRAM/하이스코어 자동 저장
  - CRT 스캔라인 필터, 원본 비율/전체 채우기 전환, 현재 화면 `cover.png` 자동 저장
  - PC 키보드(1P/2P, 한글 IME 방어), USB/블루투스 게임패드, 모바일 가상 8방향 스틱 & 6버튼 지원

## 🚀 로컬에서 실행하기

```bash
npm install

# 개발 서버 시작 (기본 ROM 경로: ~/games/mame)
npm run dev

# 다른 로컬 ROM 폴더 경로 지정
GAMES_DIR=/path/to/mame-roms npm run dev

# 프로덕션 빌드 및 미리보기
npm run build
npm run preview
```

## 📁 로컬 ROM 폴더 구성 예시

표준 MAME 플랫 폴더 구조와 게임별 하위 폴더 구조를 모두 지원합니다:

```text
~/games/mame/
├── neogeo.zip        # BIOS (루트 또는 bios/ 폴더에 넣으면 자동 인식)
├── mslug.zip         # 메탈슬러그
├── sf2ce.zip         # 스트리트 파이터 II' 챔피언 에디션
├── bublbobl.zip      # 버블보블
├── covers/           # (선택) 게임 중 ≡ → 커버 저장 시 자동 저장
│   └── mslug.png
└── .saves/           # 세이브 슬롯 & NVRAM 자동 저장 폴더
```

## ⌨️ 기본 조작키 (게임 중 `⌨️` 버튼으로 프리셋/개별 키 변경 가능)

기본값은 **오락실 배치 (`WASD` + `JKL`)** 이며, 게임 화면 좌측의 `⌨️` 버튼에서 **방향키 + `ZXC`**, **MAME 클래식 (`Ctrl`/`Alt`/`Space`)** 프리셋 전환 및 개별 키 커스텀을 재시작 없이 즉시 적용할 수 있습니다.

| 동작 | 오락실 배치 (기본) | 방향키 + ZXC | MAME 클래식 |
|---|---|---|---|
| 이동 | `W A S D` (및 `↑ ↓ ← →`) | `↑ ↓ ← →` | `↑ ↓ ← →` |
| 코인 투입 | `5` / `Tab` / `우측 Shift` | `5` / `우측 Shift` | `5` |
| 1P 시작 | `1` / `Enter` | `1` / `Enter` | `1` / `Enter` |
| 버튼 1 (공격) / 2 (점프) | `J` / `K` | `Z` / `X` | `LCtrl` / `LAlt` |
| 버튼 3 ~ 6 | `L` `U` `I` `O` | `C` `A` `S` `D` | `Space` `LShift` `Z` `X` |
| 빠른 저장 / 로드 (슬롯 1) | `F5` / `F8` | `F5` / `F8` | `F5` / `F8` |
| 일시 정지 | `P` | `P` | `P` |
