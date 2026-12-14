import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RentalService } from './lib/service.js';
import { registerTools } from './lib/tools.js';

export const name = 'dsh-rental-advisor';
export const inject = ['tools', 'skills', 'systemPrompt', 'attachments'];

export const RENTAL_SKILL_NAME = 'beijing-rental-advisor';

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));

const RENTAL_PROMPT_SECTION = [
  '北京租房助手已启用。当用户想在北京租房、找房、比较或换一批候选，或想调整预算、区域、通勤、户型/合租、居住品质、短租等找房条件时，加载 `beijing-rental-advisor` skill，并按它和 `rental_*` 工具的说明工作。',
  '用户第一次提出找房需求或要求重新开始时，只先问一句“你想找一个什么样的房子？”，然后等用户回答；不要在那之前抓取或推荐，也不要一次抛出多个问题。',
  '用户说话中途调整条件或反馈时，按 skill 增量调用 `rental_search`，先告诉用户你调整了什么，再展示新结果。不要向用户展示内部评分或排名指数，不绕过登录和验证码，不声称所有平台都已覆盖。',
].join('\n');

function readSkillContent() {
  const file = join(PACKAGE_DIR, 'skills', RENTAL_SKILL_NAME, 'SKILL.md');
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();
}

/**
 * Register the rental advisor's tools, skill, and prompt section on the host context.
 * The tool state is an in-memory per-session cache; the conversation itself is the source of user intent.
 */
export function apply(ctx, config = {}) {
  const service = new RentalService({ config });
  registerTools(ctx, service);

  const content = readSkillContent();
  ctx.skills.register({
    name: RENTAL_SKILL_NAME,
    description: '北京租房找房顾问：在公开来源检索和筛选北京房源，按通勤、性价比、居住品质、合租或短租偏好排序，支持看图核验、条件反馈和换一批。',
    whenToUse: '用户想在北京租房、找房、比较候选、修改找房条件、要更多候选，或询问已推荐房源时使用。',
    content,
    source: 'runtime',
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: join(PACKAGE_DIR, 'skills', RENTAL_SKILL_NAME) },
  });

  ctx.systemPrompt.section({
    name: 'plugin:dsh-rental-advisor',
    order: 100,
    interpolate: false,
    text: RENTAL_PROMPT_SECTION,
    retirement: '北京租房助手的附加指引已不再生效；仅当用户当前明确要求找房时，才沿用本次对话中已告知你的找房流程。',
  });
}
