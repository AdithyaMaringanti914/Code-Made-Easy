import type { CapabilityId, PermissionDecision, PermissionTarget } from './domain';
import type { PermissionGateway } from './system';

export interface AssistantToolPermissionRequest {
  toolName: string;
  requiredCapabilities: CapabilityId[];
  target?: PermissionTarget;
}

export interface AssistantPermissionResult {
  decision: PermissionDecision;
}

export const authorizeAssistantToolExecution = (
  gateway: PermissionGateway,
  request: AssistantToolPermissionRequest,
): AssistantPermissionResult => {
  const decision = gateway.authorizeOperation(
    'RUN_ASSISTANT_TOOL',
    request.target ?? { type: 'assistant', name: request.toolName },
    request.requiredCapabilities,
    'assistant',
  );
  return { decision };
};
