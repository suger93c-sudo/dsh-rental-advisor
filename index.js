import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RentalService } from './lib/service.js';
import { registerTools } from './lib/tools.js';
import { OPENING_MESSAGE } from './lib/opening.js';

export const name = 'dsh-rental-advisor';
export const inject = ['tools', 'skills', 'systemPrompt', 'attachments'];

export const RENTAL_SKILL_NAME = 'beijing-rental-advisor';

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));

const RENTAL_PROMPT_SECTION = [
  '北京租房助手已启用。当用户想在北京租房、找房、比较或换一批候选，或想调整预算、区域、通勤、户型/合租、居住品质、短租等找房条件时，加载 `beijing-rental-advisor` skill，并按它和 `rental_*` 工具的说明工作。',
  '用户第一次提出找房需求或要求重新开始时，先原样发下面这段开场白（保留三行），然后等用户回答；不要在那之前抓取或推荐：',
  '---',
  OPENING_MESSAGE,
  '---',
  '用户回答之后，每次最多只追问一个最关键的缺失项。用户中途调整条件或反馈时，按 skill 增量调用 `rental_search`，先告诉用户你调整了什么，再展示新结果。**用户明确指定要租在某个小区时，必须把小区名原样传入 `criteria.communities`，这是精确位置硬条件；不能只放到商圈、通勤地址或模糊偏好里。没有匹配就如实说本轮抓取的候选里没找到，绝不拿其他小区、同区或无位置信息的房源凑数。** 只要有目标地址，到目标地址的通勤/直线距离就是排序的主要因素（即使用户还选了性价比或品质，也不能让其他偏好压过距离）；路线估算不可用时仍按直线距离排序，但必须明确“直线距离仅用于排序，不是通勤时间”。若工具返回 address_unresolved、address_missing 或 commute_unavailable，本轮不展示任何房源，只说明目标地址无法定位/连直线距离也无法取得，并请用户更换或补充更具体的地址；只有连目标地址直线距离都取得不了才是 commute_unavailable。结果已就绪时，卡片首图必须用该条的 `previewMarkdown`（不要在回复里贴源站图片 URL），并保留 `commuteText`（含估算/直线距离说明）与 keyTags；不要向用户展示内部评分或排名指数，不绕过登录和验证码，不声称所有平台都已覆盖。',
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
