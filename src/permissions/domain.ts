export type PermissionRoleId = 'developer' | 'tester' | 'deployer' | 'beginner' | 'system' | 'anonymous';

export type ExecutionSource = 'ui' | 'assistant' | 'ipc' | 'system';

export type ActorType = 'user' | 'assistant' | 'system' | 'plugin' | 'anonymous';

export type CapabilityGroupId = 'project' | 'file' | 'assistant' | 'terminal' | 'workspace' | 'settings' | 'index';

export type CapabilityId =
  | 'OPEN_PROJECT'
  | 'OPEN_FILE'
  | 'SET_ACTIVE_FILE'
  | 'EDIT_FILE'
  | 'SAVE_FILE'
  | 'CLOSE_FILE'
  | 'EXECUTE_TERMINAL'
  | 'RUN_ASSISTANT_TOOL'
  | 'ACCESS_WORKSPACE_SETTINGS'
  | 'MODIFY_PROJECT_STRUCTURE'
  | 'UPDATE_WORKSPACE_INDEX';

export type OperationId =
  | 'OPEN_PROJECT'
  | 'OPEN_FILE'
  | 'SET_ACTIVE_FILE'
  | 'EDIT_FILE'
  | 'SAVE_FILE'
  | 'CLOSE_FILE'
  | 'EXECUTE_TERMINAL'
  | 'RUN_ASSISTANT_TOOL'
  | 'ACCESS_WORKSPACE_SETTINGS'
  | 'MODIFY_PROJECT_STRUCTURE'
  | 'UPDATE_WORKSPACE_INDEX';

export type PermissionTarget =
  | { type: 'workspace' }
  | { type: 'project'; path?: string; name?: string }
  | { type: 'file'; path?: string }
  | { type: 'index' }
  | { type: 'settings' }
  | { type: 'assistant'; name?: string }
  | { type: 'terminal'; name?: string };

export interface CapabilityDefinition {
  id: CapabilityId;
  group: CapabilityGroupId;
  label: string;
}

export interface RoleDefinition {
  id: PermissionRoleId;
  capabilityIds: CapabilityId[];
}

export type IdentityMetadata = Record<string, string | number | boolean | null>;

export interface ActorIdentity {
  actorId: string;
  actorType: ActorType;
  assignedRole: PermissionRoleId;
  metadata?: IdentityMetadata;
}

export interface PermissionContext {
  identity: ActorIdentity;
  source: ExecutionSource;
  contextIdentifier?: string;
  executionChainId?: string;
}

export interface PermissionRequest {
  actorId: string;
  actorType: ActorType;
  assignedRole: PermissionRoleId;
  identityMetadata?: IdentityMetadata;
  source: ExecutionSource;
  contextIdentifier?: string;
  executionChainId?: string;
  operation: OperationId;
  target: PermissionTarget;
  requiredCapabilities?: CapabilityId[];
  identityMissing?: boolean;
}

export interface PermissionDecision {
  granted: boolean;
  reason?: string;
  matchedCapabilities: CapabilityId[];
  policyId?: string;
}

export interface PermissionAuditEvent {
  actorId: string;
  actorType: ActorType;
  assignedRole: PermissionRoleId;
  identityMetadata?: IdentityMetadata;
  source: ExecutionSource;
  contextIdentifier?: string;
  executionChainId?: string;
  operation: OperationId;
  target: PermissionTarget;
  result: 'granted' | 'denied';
  timestamp: string;
  matchedCapabilities: CapabilityId[];
  requiredCapabilities: CapabilityId[];
  policyId?: string;
  reason?: string;
}

export interface PolicyHook {
  id: string;
  evaluate: (request: PermissionRequest, roleCapabilities: CapabilityId[]) => PermissionDecision | null;
}

export const CAPABILITIES: CapabilityDefinition[] = [
  { id: 'OPEN_PROJECT', group: 'project', label: 'Open project' },
  { id: 'OPEN_FILE', group: 'file', label: 'Open file' },
  { id: 'SET_ACTIVE_FILE', group: 'file', label: 'Set active file' },
  { id: 'EDIT_FILE', group: 'file', label: 'Edit file' },
  { id: 'SAVE_FILE', group: 'file', label: 'Save file' },
  { id: 'CLOSE_FILE', group: 'file', label: 'Close file' },
  { id: 'EXECUTE_TERMINAL', group: 'terminal', label: 'Execute terminal' },
  { id: 'RUN_ASSISTANT_TOOL', group: 'assistant', label: 'Run assistant tool' },
  { id: 'ACCESS_WORKSPACE_SETTINGS', group: 'settings', label: 'Access workspace settings' },
  { id: 'MODIFY_PROJECT_STRUCTURE', group: 'project', label: 'Modify project structure' },
  { id: 'UPDATE_WORKSPACE_INDEX', group: 'index', label: 'Update workspace index' },
];

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    id: 'developer',
    capabilityIds: [
      'OPEN_PROJECT',
      'OPEN_FILE',
      'SET_ACTIVE_FILE',
      'EDIT_FILE',
      'SAVE_FILE',
      'CLOSE_FILE',
      'EXECUTE_TERMINAL',
      'RUN_ASSISTANT_TOOL',
      'ACCESS_WORKSPACE_SETTINGS',
      'MODIFY_PROJECT_STRUCTURE',
      'UPDATE_WORKSPACE_INDEX',
    ],
  },
  {
    id: 'tester',
    capabilityIds: [
      'OPEN_PROJECT',
      'OPEN_FILE',
      'SET_ACTIVE_FILE',
      'EDIT_FILE',
      'SAVE_FILE',
      'CLOSE_FILE',
      'EXECUTE_TERMINAL',
      'RUN_ASSISTANT_TOOL',
      'UPDATE_WORKSPACE_INDEX',
    ],
  },
  {
    id: 'deployer',
    capabilityIds: [
      'OPEN_PROJECT',
      'OPEN_FILE',
      'SET_ACTIVE_FILE',
      'CLOSE_FILE',
      'EXECUTE_TERMINAL',
      'RUN_ASSISTANT_TOOL',
      'ACCESS_WORKSPACE_SETTINGS',
      'UPDATE_WORKSPACE_INDEX',
    ],
  },
  {
    id: 'beginner',
    capabilityIds: [
      'OPEN_PROJECT',
      'OPEN_FILE',
      'SET_ACTIVE_FILE',
      'CLOSE_FILE',
      'RUN_ASSISTANT_TOOL',
    ],
  },
  {
    id: 'system',
    capabilityIds: CAPABILITIES.map((capability) => capability.id),
  },
  {
    id: 'anonymous',
    capabilityIds: [],
  },
];

export const OPERATION_CAPABILITY_MAP: Record<OperationId, CapabilityId[]> = {
  OPEN_PROJECT: ['OPEN_PROJECT'],
  OPEN_FILE: ['OPEN_FILE'],
  SET_ACTIVE_FILE: ['SET_ACTIVE_FILE'],
  EDIT_FILE: ['EDIT_FILE'],
  SAVE_FILE: ['SAVE_FILE'],
  CLOSE_FILE: ['CLOSE_FILE'],
  EXECUTE_TERMINAL: ['EXECUTE_TERMINAL'],
  RUN_ASSISTANT_TOOL: ['RUN_ASSISTANT_TOOL'],
  ACCESS_WORKSPACE_SETTINGS: ['ACCESS_WORKSPACE_SETTINGS'],
  MODIFY_PROJECT_STRUCTURE: ['MODIFY_PROJECT_STRUCTURE'],
  UPDATE_WORKSPACE_INDEX: ['UPDATE_WORKSPACE_INDEX'],
};
