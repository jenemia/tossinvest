// 분석 서버 설정. 경로·실행 파일은 전부 환경변수로 바꿀 수 있다.
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(ROOT, '..');

export const cfg = {
  HOST: process.env.HOST || '127.0.0.1',
  PORT: Number(process.env.PORT || 4220),
  CLAUDE: process.env.CLAUDE || '/Users/you/.local/bin/claude',
  REPORT_MODEL: process.env.REPORT_MODEL || '', // 비우면 claude 기본 모델
  TIMEOUT_MS: Number(process.env.REPORT_TIMEOUT_MIN || 20) * 60_000,
  MAX_RUNNING: Number(process.env.MAX_RUNNING || 2), // 동시에 만드는 리포트 수
  MAX_PROCS: Number(process.env.MAX_PROCS || 8), // 서버 전체 claude 프로세스 동시 실행 수(넘치면 줄 섬)
  // 리포트 도표 규칙: github.com/cathrynlavery/diagram-design 스킬(vendor 에 clone)
  DIAGRAM_SKILL: process.env.DIAGRAM_SKILL || path.join(REPO, 'vendor/diagram-design/skills/diagram-design'),
  // 투자자 페르소나: github.com/virattt/ai-hedge-fund (vendor 에 clone, 프롬프트 텍스트만 읽음)
  PERSONA_DIR: process.env.PERSONA_DIR || path.join(REPO, 'vendor/ai-hedge-fund/hedge_fund/signals'),
  DATA_DIR: process.env.DATA_DIR || path.join(ROOT, 'data-store'),
  TOKEN_FILE: process.env.ANALYST_TOKEN_FILE || path.join(os.homedir(), '.config/analyst/token'),
  RECOMMEND_AUTO: process.env.RECOMMEND_AUTO !== 'off', // 매달 말일 종목 추천 자동 발행
};
