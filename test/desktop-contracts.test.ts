import { describe, expect, it } from 'vitest';
import { appSettingsV1Schema, cognitive1McpTools, conversationRecordV1Schema, conversationTurnSchema, createDefaultSettings, DIRECT_PROVIDER_ORDER, directProviderPreset, migrateDeepSeekModel, migrateConversation, migrateSettings, parseIpcInput, safeParsePersistedEvent, withStudioHelper } from '../packages/contracts/src';

describe('desktop contracts', () => {
  it('accepts a Studio brief export request with a project id', () => {
    expect(parseIpcInput('studio:brief-export', { projectId: 'studio-1' })).toEqual({ projectId: 'studio-1' });
    expect(() => parseIpcInput('studio:brief-export', { projectId: '' })).toThrow();
  });

  it('creates a valid default settings record', () => {
    const settings = createDefaultSettings();
    expect(appSettingsV1Schema.parse(settings)).toEqual(settings);
    expect(settings.defaultAgent).toBe('codex');
    expect(settings.defaultAutonomy).toBe('ask');
    expect(settings.theme).toBe('code');
    expect(settings.directApi).toMatchObject({ enabled: true, provider: 'openai', model: 'gpt-6-astra' });
    expect(settings.learningTutor).toMatchObject({ enabled: true, provider: 'openai', model: 'gpt-6-astra' });
    expect(settings.localFirst).toBe(true);
    expect(settings.editor).toEqual({
      autoSave: true,
      autoSaveDelayMs: 1_000,
      formatOnSave: true,
      // The look of the editor: every helper on except the minimap and wrapping.
      bracketColors: true, guides: true, stickyScroll: true, ligatures: true, smoothScrolling: true, minimap: false, wordWrap: false,
      errorLens: true, gitBlame: true, todoHighlight: true, colorSwatches: true, linkedTagEditing: true, inlayHints: true, fileIcons: true, changeBars: true,
    });
    expect(settings.cognitive1.overwatch).toEqual({
      enabled: false,
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      credentialId: 'cognitive1.overwatch',
      model: 'deepseek-v4-pro',
      autoRejectThreshold: 0.85,
      autoApprove: false,
    });
  });

  it('defaults web search off and keeps it separate from the model provider', () => {
    const settings = createDefaultSettings();
    expect(settings.webSearch).toEqual({
      enabled: false,
      fetchEnabled: true,
      source: 'searxng',
      endpoint: 'http://127.0.0.1:8080',
      credentialId: '',
      results: 5,
      maxSearchesPerRun: 5,
      maxFetchesPerRun: 8,
      timeoutMs: 15_000,
    });
    expect(() => appSettingsV1Schema.parse({ ...settings, webSearch: { ...settings.webSearch, extra: true } })).toThrow();
    expect(directProviderPreset('deepseek').credentialId).toBe('provider.deepseek');
  });

  it('fills web search defaults for settings saved before it existed', () => {
    const legacy = createDefaultSettings() as Record<string, unknown>;
    delete legacy.webSearch;
    const migrated = migrateSettings(legacy);
    expect(migrated.webSearch).toMatchObject({ enabled: false, source: 'searxng', maxSearchesPerRun: 5 });
  });

  it('lets a steered message carry the chips attached beside it', () => {
    const image = { type: 'image', name: 'shot.png', path: 'attachments/shot.png', dataUrl: 'data:image/png;base64,AAAA' };
    expect(parseIpcInput('agents:interject', { conversationId: 'conv-1', text: 'look at this', contextChips: [image, { type: 'file', path: 'src/a.ts' }] }))
      .toMatchObject({ conversationId: 'conv-1', contextChips: [image, { type: 'file', path: 'src/a.ts' }] });
    // Words alone still work, and a malformed chip is refused before it reaches the run.
    expect(parseIpcInput('agents:interject', { conversationId: 'conv-1', text: 'just words' })).toEqual({ conversationId: 'conv-1', text: 'just words' });
    expect(() => parseIpcInput('agents:interject', { conversationId: 'conv-1', text: 'x', contextChips: [{ type: 'image' }] })).toThrow();
  });

  it('accepts a web search update and rejects an unknown field', () => {
    expect(parseIpcInput('settings:update', { webSearch: { enabled: true, source: 'brave' } })).toMatchObject({
      webSearch: { enabled: true, source: 'brave' },
    });
    expect(() => parseIpcInput('settings:update', { webSearch: { nope: true } })).toThrow();
    expect(() => parseIpcInput('settings:update', { webSearch: { source: 'not-a-source' } })).toThrow();
  });

  it('ships current provider model catalogs', () => {
    expect(directProviderPreset('openai')).toMatchObject({
      defaultModel: 'gpt-6-astra',
      models: expect.arrayContaining(['gpt-6-astra', 'gpt-5.6-terra', 'gpt-5.6-luna']),
    });
    expect(directProviderPreset('deepseek')).toMatchObject({
      defaultModel: 'deepseek-v4-pro',
      models: ['deepseek-flash', 'deepseek-v4-pro'],
    });
    expect(migrateDeepSeekModel('deepseek-flash')).toBe('deepseek-flash');
    expect(migrateDeepSeekModel('deepseek-v4.1-flash')).toBe('deepseek-flash');
    expect(migrateDeepSeekModel('DeepSeek-V4-Pro-0813')).toBe('deepseek-v4-pro');
    expect(directProviderPreset('openrouter')).toMatchObject({
      defaultModel: 'openai/gpt-6-astra',
      models: expect.arrayContaining([
        'openai/gpt-6-astra',
        'anthropic/claude-opus-5.5',
        'google/gemini-3.8-flash',
        'x-ai/grok-4.20',
        'deepseek/deepseek-v4.1-flash',
      ]),
    });
    expect(directProviderPreset('xai')).toMatchObject({
      defaultModel: 'grok-4.20',
      models: expect.arrayContaining(['grok-4.20', 'grok-4.20-reasoning', 'grok-4.7']),
    });
    expect(directProviderPreset('together').models).toEqual(expect.arrayContaining([
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'Qwen/Qwen3.8-2.4T-A95B',
    ]));
    expect(directProviderPreset('fireworks').models).toEqual(expect.arrayContaining([
      'accounts/fireworks/models/deepseek-v4p1-flash',
      'accounts/fireworks/models/kimi-k3',
    ]));
    expect(directProviderPreset('zai')).toMatchObject({
      id: 'zai',
      protocol: 'chat-completions',
      defaultBaseUrl: 'https://api.z.ai/api/paas/v4',
      defaultModel: 'glm-5.3',
      credentialId: 'provider.zai',
      supportsTools: true,
      models: expect.arrayContaining(['glm-5.3', 'glm-4.7']),
    });
    expect(directProviderPreset('moonshot')).toMatchObject({
      id: 'moonshot',
      protocol: 'chat-completions',
      defaultBaseUrl: 'https://api.moonshot.ai/v1',
      defaultModel: 'kimi-k3',
      credentialId: 'provider.moonshot',
      supportsTools: true,
      models: expect.arrayContaining(['kimi-k3', 'kimi-k2.6']),
    });
    expect(DIRECT_PROVIDER_ORDER).toEqual(expect.arrayContaining(['zai', 'moonshot']));
  });

  it('rejects malformed IPC before main handles it', () => {
    expect(() => parseIpcInput('projects:open', { id: '' })).toThrow();
    expect(() => parseIpcInput('conversations:get', { id: 42 })).toThrow();
    expect(() => parseIpcInput('agents:cancel', { conversationId: '' })).toThrow();
    expect(() => parseIpcInput('agents:sign-in', { agent: 'unknown' })).toThrow();
    expect(parseIpcInput('projects:open', { id: 'project-1' })).toEqual({ id: 'project-1' });
    expect(parseIpcInput('agents:cancel', { conversationId: 'conv-1' })).toEqual({ conversationId: 'conv-1' });
    expect(parseIpcInput('agents:sign-in', { agent: 'codex' })).toEqual({ agent: 'codex' });
    expect(parseIpcInput('agents:install', { agent: 'kimi' })).toEqual({ agent: 'kimi' });
    expect(() => parseIpcInput('agents:install', { agent: 'unknown' })).toThrow();
    expect(parseIpcInput('settings:update', { directApi: { provider: 'openrouter' } })).toMatchObject({
      directApi: { provider: 'openrouter' },
    });
    expect(parseIpcInput('settings:update', { directApi: { provider: 'deepseek' } })).toMatchObject({
      directApi: { provider: 'deepseek' },
    });
    expect(parseIpcInput('settings:update', { directApi: { provider: 'zai' } })).toMatchObject({
      directApi: { provider: 'zai' },
    });
    expect(parseIpcInput('settings:update', { directApi: { provider: 'moonshot' } })).toMatchObject({
      directApi: { provider: 'moonshot' },
    });
    expect(parseIpcInput('settings:update', { learningTutor: { provider: 'deepseek', model: 'deepseek-v4-pro' } })).toMatchObject({
      learningTutor: { provider: 'deepseek', model: 'deepseek-v4-pro' },
    });
    expect(parseIpcInput('providers:list-models', {
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      credentialId: 'provider.openrouter',
    })).toMatchObject({ provider: 'openrouter' });
    expect(parseIpcInput('providers:probe-model', {
      provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1', credentialId: 'provider.lmstudio', model: 'qwen3-coder',
    })).toEqual({ provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1', credentialId: 'provider.lmstudio', model: 'qwen3-coder' });
    expect(() => parseIpcInput('providers:probe-model', { provider: 'lmstudio', baseUrl: 'not a URL', credentialId: 'x', model: '' })).toThrow();
    expect(parseIpcInput('settings:update', { theme: 'light' })).toEqual({ theme: 'light' });
    expect(parseIpcInput('settings:update', { localFirst: true })).toEqual({ localFirst: true });
    expect(parseIpcInput('settings:update', { localFirstHelperChoices: ['learningTutor'] })).toEqual({ localFirstHelperChoices: ['learningTutor'] });
    expect(() => parseIpcInput('settings:update', { localFirstHelperChoices: ['unknown'] })).toThrow();
    expect(parseIpcInput('settings:update', { gatewayOwnHardware: true })).toEqual({ gatewayOwnHardware: true });
    expect(parseIpcInput('settings:update', { gatewayAwayUrl: 'https://relay.example/v1', gatewayCredentialId: 'provider.gateway' })).toEqual({ gatewayAwayUrl: 'https://relay.example/v1', gatewayCredentialId: 'provider.gateway' });
    expect(parseIpcInput('settings:update', { gatewayHomeUrl: 'http://192.168.1.20:8000/v1' })).toEqual({ gatewayHomeUrl: 'http://192.168.1.20:8000/v1' });
    expect(() => parseIpcInput('settings:update', { gatewayHomeUrl: 'http://192.168.1.20:1234/v1' })).toThrow(/port 1234/i);
    expect(parseIpcInput('settings:update', { editor: { autoSave: false, autoSaveDelayMs: 1_500 } })).toEqual({
      editor: { autoSave: false, autoSaveDelayMs: 1_500 },
    });
    expect(() => parseIpcInput('settings:update', { editor: { autoSaveDelayMs: 50 } })).toThrow();
    expect(parseIpcInput('settings:update', {
      cognitive1: {
        overwatch: {
          enabled: true,
          provider: 'deepseek',
          baseUrl: 'https://api.deepseek.com',
          credentialId: 'cognitive1.overwatch',
          model: 'deepseek-v4-pro',
          autoRejectThreshold: 0.9,
        },
      },
    })).toMatchObject({
      cognitive1: {
        overwatch: {
          enabled: true,
          autoRejectThreshold: 0.9,
        },
      },
    });
    expect(parseIpcInput('settings:update', {
      cognitive1: {
        overwatch: {
          enabled: true,
          provider: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          credentialId: 'cognitive1.overwatch',
          model: 'gpt-6-astra',
          autoRejectThreshold: 0.9,
        },
      },
    })).toMatchObject({
      cognitive1: {
        overwatch: {
          provider: 'openai',
        },
      },
    });
    expect(parseIpcInput('context:preview', { projectId: 'project-1' })).toEqual({ projectId: 'project-1' });
    expect(() => parseIpcInput('context:preview', { projectId: '' })).toThrow();
    expect(parseIpcInput('agents:run', {
      conversationId: 'conv-1',
      prompt: 'Inspect',
      agent: 'codex',
      execution: 'api',
      route: 'direct',
      autonomy: 'ask',
      displaySource: 'kai',
      taskScope: { allowedFiles: ['src/parser.ts'], checkCommand: 'npm test -- parser' },
    })).toMatchObject({ execution: 'api', displaySource: 'kai', taskScope: { allowedFiles: ['src/parser.ts'] } });
    expect(() => parseIpcInput('agents:run', {
      conversationId: 'conv-1', prompt: 'Inspect', agent: 'codex', route: 'direct', autonomy: 'ask',
      taskScope: { allowedFiles: ['../outside.ts'], checkCommand: null },
    })).toThrow();
    expect(parseIpcInput('auto:start', {
      projectId: 'project-1', prompt: 'Inspect', agent: 'codex', route: 'direct', autonomy: 'ask',
      taskScope: { allowedFiles: ['src/parser.ts'], checkCommand: 'npm test -- parser' },
      apiConnection: { provider: 'deepseek', credentialId: 'provider.deepseek', model: 'deepseek-v4-pro' },
    })).toMatchObject({ taskScope: { allowedFiles: ['src/parser.ts'], checkCommand: 'npm test -- parser' }, apiConnection: { provider: 'deepseek' } });
    expect(conversationTurnSchema.parse({
      id: 'turn-kai', role: 'user', text: 'Continue the plan.', createdAt: new Date().toISOString(), displaySource: 'kai',
    })).toMatchObject({ role: 'user', displaySource: 'kai' });
    expect(parseIpcInput('conversations:compact', { conversationId: 'conv-1' })).toEqual({
      conversationId: 'conv-1',
    });
    expect(() => parseIpcInput('conversations:compact', { conversationId: '' })).toThrow();
  });

  it('persists durable conversation compaction metadata', () => {
    const now = new Date().toISOString();
    const conversation = conversationRecordV1Schema.parse({
      schemaVersion: 1,
      id: 'conv-compacted',
      projectId: 'project-1',
      title: 'Compact this thread',
      createdAt: now,
      updatedAt: now,
      archived: false,
      unread: false,
      activeAgent: 'codex',
      route: 'direct',
      autonomy: 'ask',
      execution: 'api',
      compaction: {
        summary: 'Objective: finish the desktop feature.',
        createdAt: now,
        throughTurnIndex: 3,
        originalTurns: 4,
        originalCharacters: 1_200,
      },
      turns: [],
      events: [],
    });
    expect(conversation.compaction).toMatchObject({
      throughTurnIndex: 3,
      originalTurns: 4,
    });
  });

  it('reads a stored conversation that predates the Autopilot origin, and one that has it', () => {
    const now = new Date().toISOString();
    const stored = {
      schemaVersion: 1,
      id: 'conv-old',
      projectId: 'project-1',
      title: 'Ordinary chat',
      createdAt: now,
      updatedAt: now,
      archived: false,
      unread: false,
      activeAgent: 'codex',
      route: 'direct',
      autonomy: 'ask',
      turns: [],
      events: [],
    };
    // The field is optional and the schema is strict: a record written before it existed has to still load, since
    // these are files on the user's disk rather than anything KAI rebuilds.
    expect(conversationRecordV1Schema.parse(stored).origin).toBeUndefined();

    // And a conversation Autopilot opened carries the plan it belongs to, which is what the composer reads to find
    // the right status: Autopilot is keyed by the Studio plan's id, not the desktop project it is registered as.
    expect(conversationRecordV1Schema.parse({
      ...stored,
      origin: { kind: 'autopilot', studioProjectId: 'studio_1', cardId: 'pricing', cardTitle: 'Pricing page' },
    }).origin).toEqual({ kind: 'autopilot', studioProjectId: 'studio_1', cardId: 'pricing', cardTitle: 'Pricing page' });
  });

  it('reads a stored conversation that predates sideOf, and tags one asked as a side question', () => {
    const now = new Date().toISOString();
    const stored = {
      schemaVersion: 1,
      id: 'conv-old',
      projectId: 'project-1',
      title: 'Ordinary chat',
      createdAt: now,
      updatedAt: now,
      archived: false,
      unread: false,
      activeAgent: 'codex',
      route: 'direct',
      autonomy: 'ask',
      turns: [],
      events: [],
    };
    expect(conversationRecordV1Schema.parse(stored).sideOf).toBeUndefined();
    expect(conversationRecordV1Schema.parse({ ...stored, id: 'conv-side', sideOf: 'conv-old' }).sideOf).toBe('conv-old');
  });

  it('validates and normalizes brain IPC requests', () => {
    expect(parseIpcInput('brain:search', { query: ' isolated ', type: 'patterns' })).toMatchObject({
      query: 'isolated',
      tag: '',
      type: 'patterns',
      project: '',
      global: false,
      mode: 'lexical',
      maxResults: 25,
    });
    expect(() => parseIpcInput('brain:search', { maxResults: 0 })).toThrow();
    expect(() => parseIpcInput('brain:update-field', { title: 'entry', field: 'bad:field', value: 'x' })).toThrow();
    expect(parseIpcInput('cognitive1:tool', { tool: 'brain_recall', arguments: { query: 'desktop' } })).toEqual({
      tool: 'brain_recall',
      arguments: { query: 'desktop' },
    });
    expect(parseIpcInput('cognitive1:tool', { tool: 'brain_status' })).toEqual({
      tool: 'brain_status',
      arguments: {},
    });
    expect(cognitive1McpTools).toEqual(expect.arrayContaining([
      'brain_recall',
      'session_start',
      'project_init',
      'context_pack',
      'compaction_check',
      'style_guide_extract',
    ]));
    expect(() => parseIpcInput('cognitive1:tool', { tool: 'arbitrary_tool' })).toThrow();
  });

  it('validates and normalizes proxy history requests', () => {
    expect(parseIpcInput('proxy:history', { search: ' smoke ', agent: 'claude', status: '5xx' })).toMatchObject({
      search: 'smoke',
      agent: 'claude',
      status: '5xx',
      page: 1,
      limit: 50,
    });
    expect(() => parseIpcInput('proxy:history', { limit: 0 })).toThrow();
    expect(() => parseIpcInput('proxy:history', { agent: 'unknown' })).toThrow();
    expect(() => parseIpcInput('proxy:history-detail', { id: '' })).toThrow();
  });

  it('accepts opt-in timed routing without changing other route actions', () => {
    expect(parseIpcInput('proxy:route-action', {
      agent: 'claude',
      action: 'route',
      routeUntil: 1_800_000_000_000,
    })).toEqual({
      agent: 'claude',
      action: 'route',
      routeUntil: 1_800_000_000_000,
    });
    expect(parseIpcInput('proxy:route-action', { agent: 'codex', action: 'direct' })).toEqual({
      agent: 'codex',
      action: 'direct',
    });
    expect(() => parseIpcInput('proxy:route-action', { agent: 'claude', action: 'route', routeUntil: -1 })).toThrow();
  });

  it('rejects malformed persisted events', () => {
    expect(safeParsePersistedEvent({ type: 'text.delta', text: 'missing envelope' }).success).toBe(false);
    expect(
      safeParsePersistedEvent({
        schemaVersion: 1,
        id: 'evt-1',
        taskId: 'task-1',
        timestamp: new Date().toISOString(),
        type: 'text.delta',
        text: 'hello',
        channel: 'assistant',
      }).success,
    ).toBe(true);
  });

  it('migrates legacy settings without carrying unknown secret fields forward', () => {
    const migrated = migrateSettings({
      defaultAgent: 'claude',
      defaultRoute: 'proxy',
      defaultAutonomy: 'review',
      windowBounds: { width: 100, height: 100 },
      proxyApiKey: 'should-not-survive',
    });

    expect(migrated.defaultAgent).toBe('claude');
    expect(migrated.defaultRoute).toBe('proxy');
    expect(migrated.defaultAutonomy).toBe('ask');
    expect(migrated.theme).toBe('dark');
    expect(migrated.directApi.provider).toBe('openai');
    expect(migrated.directApi.model).toBe('gpt-6-astra');
    expect(migrated.learningTutor).toMatchObject({ enabled: true, provider: 'openai', model: 'gpt-6-astra' });
    expect(migrated.windowBounds).toBeNull();
    expect('proxyApiKey' in migrated).toBe(false);
  });

  it('adds Overwatch defaults without discarding an existing C1 configuration', () => {
    const migrated = migrateSettings({
      cognitive1: {
        enabled: true,
        endpoint: 'http://127.0.0.1:9999',
        dataPath: 'C:\\KAI\\brain',
      },
    });

    expect(migrated.cognitive1).toMatchObject({
      enabled: true,
      endpoint: 'http://127.0.0.1:9999',
      dataPath: 'C:\\KAI\\brain',
      overwatch: {
        enabled: false,
        provider: 'deepseek',
        model: 'deepseek-v4-pro',
      },
    });
  });

  it('migrates the existing Direct API connection into an independent Learning Tutor connection', () => {
    const migrated = migrateSettings({
      directApi: {
        enabled: false,
        provider: 'deepseek',
        model: 'deepseek-chat',
        baseUrl: 'https://api.deepseek.com',
        credentialId: 'provider.deepseek',
      },
    });

    expect(migrated.directApi.enabled).toBe(false);
    expect(migrated.learningTutor).toEqual({
      enabled: true,
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com',
      credentialId: 'provider.deepseek',
    });
    expect(migrated.localFirst).toBe(false);
    expect(migrated.localFirstHelperChoices).toContain('learningTutor');

    const completeLegacy = { ...createDefaultSettings(), directApi: migrated.directApi } as Record<string, unknown>;
    delete completeLegacy.learningTutor;
    delete completeLegacy.localFirstHelperChoices;
    expect(appSettingsV1Schema.safeParse(completeLegacy).success).toBe(false);
    expect(migrateSettings(completeLegacy).learningTutor).toEqual(migrated.learningTutor);
    expect(migrateSettings(completeLegacy).localFirstHelperChoices).toContain('promptGuide');
  });

  it('normalizes legacy stdio MCP settings and accepts remote HTTP MCP settings', () => {
    const migrated = migrateSettings({
      mcpServers: [{
        id: 'legacy',
        name: 'Legacy local MCP',
        enabled: true,
        command: 'npx',
        args: ['legacy-server'],
        cwd: null,
        envCredentialIds: {},
      }],
    });
    expect(migrated.mcpServers[0]).toMatchObject({ id: 'legacy', transport: 'stdio', command: 'npx' });

    const parsed = appSettingsV1Schema.parse({
      ...createDefaultSettings(),
      mcpServers: [{
        id: 'remote',
        name: 'Remote MCP',
        enabled: true,
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        headerCredentialIds: { Authorization: 'mcp.remote' },
      }],
    });
    expect(parsed.mcpServers[0]).toMatchObject({ transport: 'http', url: 'https://mcp.example.com/mcp' });
  });

  it('migrates a legacy conversation into the versioned record and drops unsafe content', () => {
    const migrated = migrateConversation({
      id: 'conv-legacy',
      title: 'Old conversation',
      activeAgent: 'qwen',
      events: ['legacy arbitrary payload'],
    });

    expect(conversationRecordV1Schema.parse(migrated)).toEqual(migrated);
    expect(migrated.events).toEqual([]);
    expect(migrated.activeAgent).toBe('qwen');
  });
});

describe('a Studio helper’s view of the settings', () => {
  it('routes the helper on a copy, leaving the saved settings as they were', () => {
    const settings = { ...createDefaultSettings(), localFirst: true, gatewayOwnHardware: true, gatewayAwayUrl: 'https://relay.example/v1' };
    const before = structuredClone(settings);
    const seen = withStudioHelper(settings);
    expect(seen.promptGuide.model).toBe('gateway/general');
    expect(settings).toEqual(before);
  });
});
