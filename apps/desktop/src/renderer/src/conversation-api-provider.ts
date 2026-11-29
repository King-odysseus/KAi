import { LOCAL_FIRST_POLICY, type ApiConnection } from '@kai/contracts';
import type { LeadApiProviderChoice } from './components/lead-model-selection';

export function providerChoiceKey(connection: Pick<ApiConnection, 'provider' | 'credentialId'>): string {
  return `${connection.provider}:${connection.credentialId ?? ''}`;
}

const isGatewayModel = (model: string | undefined): boolean => Boolean(model?.startsWith('gateway/'));

/**
 * The providers as the Workspace composer offers them. The inventory starts the person's gateway on the Lead's general
 * route; the composer writes code, so it starts on the coding route, unless Settings already names a model for it.
 */
export function workspaceProviders(
  providers: readonly LeadApiProviderChoice[],
  settingsDefault: Pick<ApiConnection, 'provider' | 'credentialId' | 'model'>,
  localRoute: ApiConnection | null,
): LeadApiProviderChoice[] {
  return providers.map((item) => {
    const key = providerChoiceKey(item);
    if (localRoute?.model && key === providerChoiceKey(localRoute)) return { ...item, defaultModel: localRoute.model, ...(localRoute.baseUrl ? { baseUrl: localRoute.baseUrl } : {}) };
    if (key === providerChoiceKey(settingsDefault) && settingsDefault.model) return { ...item, defaultModel: settingsDefault.model };
    return item.defaultModel === 'gateway/general' ? { ...item, defaultModel: LOCAL_FIRST_POLICY.workspace.model } : item;
  });
}

/** A chosen model goes with the connection only when it belongs there: a gateway route to the gateway, never elsewhere. */
export function withComposerModel(connection: ApiConnection | undefined, model: string | undefined): ApiConnection | undefined {
  if (!connection || !model || isGatewayModel(model) !== isGatewayModel(connection.model)) return connection;
  return { ...connection, model };
}

/**
 * The connection a Workspace run uses: the conversation's own choice, then the Local first route. Nothing at all means
 * Settings decides, as it did before there was a choice.
 */
export function workspaceConnection(
  providers: readonly LeadApiProviderChoice[],
  chosenKey: string | undefined,
  localRoute: ApiConnection | null,
): ApiConnection | undefined {
  return (chosenKey ? connectionForConversationProvider(providers, chosenKey) : undefined) ?? localRoute ?? undefined;
}

export function connectionForConversationProvider(
  providers: readonly LeadApiProviderChoice[],
  selectedKey: string,
): ApiConnection | undefined {
  const choice = providers.find((item) => providerChoiceKey(item) === selectedKey);
  if (!choice) return undefined;
  return {
    provider: choice.provider,
    credentialId: choice.credentialId,
    ...(choice.baseUrl ? { baseUrl: choice.baseUrl } : {}),
    ...(choice.defaultModel ? { model: choice.defaultModel } : {}),
  };
}
