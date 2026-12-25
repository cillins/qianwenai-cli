// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** Site configuration for QianwenAI CLI. */
export const site = {
  key: 'qianwen',
  cliName: 'qianwenai',
  cliDisplayName: 'QianwenAI CLI',
  keychainService: 'qianwenai-cli',
  keychainAccount: 'cli_credentials',
  envPrefix: 'QIANWEN',
  configDirName: '.qianwenai',
  localConfigFile: '.qianwenai.json',
  apiEndpoint: 'https://cli.qianwenai.com',
  csDataEndpoint: 'https://cs-data.qianwenai.com',
  authEndpoint: 'https://t.qianwenai.com',
  dashscopeEndpoint: 'https://dashscope.aliyuncs.com',
  beijingEndpoint: 'https://cn-beijing.maas.qianwenaiapi.com',
  agentInfraEndpoint: 'https://maas.qianwenaiapi.com',
  managedAgentEndpoint: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/agentstudio',
  dashscopeEndpointName: 'dashscope',
  tokenPlanEndpoint: 'https://token-plan.maas.qianwenaiapi.com',
  websiteUrl: 'www.qianwenai.com',
  docsBaseUrl: 'https://platform.qianwenai.com/docs',
  userAgentPrefix: 'qianwenai-cli',
  sourceChannel: 'qianwenai-cli',
  replPrompt: 'qianwenai ▸ ',
  apiKeyConsoleUrl: 'https://platform.qianwenai.com/home/api-keys',
  apiKeyEnvAliases: [],
  doctorTitle: 'QianwenAI CLI Doctor',
  npmPackage: 'qianwenai-cli',
  features: {
    enableRepl: true,
    enableUsageBreakdown: true,
    enableFreeTier: true,
    enableModelSearch: true,
    enableTokenPlan: true,
    customHeaders: {},
    cdnBaseUrl: 'https://alioth.alicdn.com/model-mapping',
    modelOfflineUrl: 'https://alioth.alicdn.com/model/prod/model-offline.json',
    tokenPlanCommodityCodes: {
      teams: 'sfm_tokenplanteams_dp_cn',
      personal: 'sfm_tokenplanpersonal_dp_cn',
      soloBuy: 'sfm_tokenplansolo_public_cn',
      addon: 'sfm_tokenplanteamsaddon_dp_cn',
    },
    currency: 'CNY',
    workorder: {
      siteTag: 'qianwenai',
      productCodes: ['bailian'],
    },
  },
  defaults: {
    language: 'zh-CN',
  },
  uiTheme: {
    brand: '#3047F5',
    sectionTitle: '#3047F5',
    info: '#4F6DFF',
    data: '#5D7CFF',
    accent: '#F59E0B',
    success: '#22C55E',
    warning: '#F59E0B',
    error: '#EF4444',
    border: '#3047F5',
    muted: '#6B7280',
    tableHeader: {
      bg: '#3047F5',
      fg: '#FFFFFF',
    },
    progressGradient: {
      from: '#263BDE',
      to: '#B8C7FF',
    },
  },
};

declare const __VERSION__: string;

/** Brand-prefixed User-Agent for outbound requests, e.g. `qianwenai-cli/<version>`. */
export function sourceUserAgent(): string {
  const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '0.0.0-dev';
  return `${site.userAgentPrefix}/${version}`;
}

/** Guidance shown when a Token Plan key targets a model the plan does not support. */
export function tokenPlanModelUnsupportedMessage(): string {
  const personal = `${site.docsBaseUrl}/token-plan/personal/token-plan-personal-overview`;
  const team = `${site.docsBaseUrl}/token-plan/team/token-plan-team-overview`;
  return [
    '模型调用失败，可能原因：',
    '1. 模型 ID 拼写有误',
    '2. 该模型不在 Token Plan 支持范围内',
    '',
    '查看 Token Plan 支持的模型清单：',
    `  个人版：${personal}`,
    `  团队版：${team}`,
  ].join('\n');
}

/** Guidance shown when a Token Plan key is used to upload a local file. */
export function tokenPlanLocalUploadMessage(): string {
  return [
    '此入口需要临时 OSS 上传，使用 Token Plan 密钥（sk-sp-）时无法上传本地文件。',
    '请提供模型可访问的 HTTPS URL，或显式改用按量付费密钥。',
  ].join('\n');
}
