import {
  OPERATION_CAPABILITY_MAP,
  ROLE_DEFINITIONS,
  type CapabilityId,
  type ExecutionSource,
  type IdentityMetadata,
  type OperationId,
  type PermissionDecision,
  type PermissionRequest,
  type PermissionRoleId,
  type PermissionTarget,
  type ActorIdentity,
  type PermissionContext,
} from './domain';
import { InMemoryPermissionAuditLogger, PermissionEngine } from './engine';

export interface PermissionGateway {
  authorizeOperation: (
    operation: OperationId,
    target: PermissionTarget,
    requiredCapabilities?: CapabilityId[],
    sourceOverride?: ExecutionSource,
  ) => PermissionDecision;
  canCapability: (capability: CapabilityId, roleOverride?: PermissionRoleId) => boolean;
}

export class PermissionContextStore {
  private context: PermissionContext | null = null;

  setIdentity(identity: ActorIdentity, options?: { source?: ExecutionSource; contextIdentifier?: string; executionChainId?: string }) {
    this.context = {
      identity,
      source: options?.source ?? this.context?.source ?? 'ui',
      contextIdentifier: options?.contextIdentifier ?? this.context?.contextIdentifier,
      executionChainId: options?.executionChainId ?? this.context?.executionChainId,
    };
  }

  setAnonymousIdentity(options?: { source?: ExecutionSource; contextIdentifier?: string; executionChainId?: string }) {
    this.setIdentity(
      { actorId: 'anonymous', actorType: 'anonymous', assignedRole: 'anonymous' },
      options,
    );
  }

  clearIdentity() {
    this.context = null;
  }

  setAssignedRole(role: PermissionRoleId) {
    if (!this.context) return false;
    this.context = { ...this.context, identity: { ...this.context.identity, assignedRole: role } };
    return true;
  }

  setExecutionSource(source: ExecutionSource) {
    if (!this.context) return false;
    this.context = { ...this.context, source };
    return true;
  }

  setContextIdentifiers(identifiers: { contextIdentifier?: string; executionChainId?: string }) {
    if (!this.context) return false;
    this.context = { ...this.context, ...identifiers };
    return true;
  }

  getContext() {
    if (!this.context) return null;
    return {
      identity: { ...this.context.identity, metadata: this.context.identity.metadata ? { ...this.context.identity.metadata } : undefined },
      source: this.context.source,
      contextIdentifier: this.context.contextIdentifier,
      executionChainId: this.context.executionChainId,
    };
  }

  async withContext<T>(
    identity: ActorIdentity,
    options: { source?: ExecutionSource; contextIdentifier?: string; executionChainId?: string } | undefined,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    const previous = this.context;
    this.setIdentity(identity, options);
    try {
      return await operation();
    } finally {
      this.context = previous;
    }
  }
}

export class PermissionGatewayService implements PermissionGateway {
  private engine: PermissionEngine;
  private context: PermissionContextStore;

  constructor(engine: PermissionEngine, context: PermissionContextStore) {
    this.engine = engine;
    this.context = context;
  }

  authorizeOperation(
    operation: OperationId,
    target: PermissionTarget,
    requiredCapabilities?: CapabilityId[],
    sourceOverride?: ExecutionSource,
  ): PermissionDecision {
    const context = this.context.getContext();
    const identity = context?.identity;
    const actorId = identity?.actorId ?? 'anonymous';
    const actorType = identity?.actorType ?? 'anonymous';
    const assignedRole = identity?.assignedRole ?? 'anonymous';
    const identityMetadata: IdentityMetadata | undefined = identity?.metadata;
    const source = sourceOverride ?? context?.source ?? 'system';
    const identityMissing = !identity;

    const request: PermissionRequest = {
      actorId,
      actorType,
      assignedRole,
      identityMetadata,
      source,
      contextIdentifier: context?.contextIdentifier,
      executionChainId: context?.executionChainId,
      operation,
      target,
      requiredCapabilities,
      identityMissing,
    };
    return this.engine.authorize(request);
  }

  canCapability(capability: CapabilityId, roleOverride?: PermissionRoleId): boolean {
    const context = this.context.getContext();
    const role = roleOverride ?? context?.identity.assignedRole;
    if (!role) return false;
    return this.engine.can(role, capability);
  }
}

const auditLogger = new InMemoryPermissionAuditLogger();
const permissionEngine = new PermissionEngine(ROLE_DEFINITIONS, auditLogger);
const permissionContext = new PermissionContextStore();
const permissionGateway = new PermissionGatewayService(permissionEngine, permissionContext);

export const permissionSystem = {
  engine: permissionEngine,
  gateway: permissionGateway,
  context: permissionContext,
  audit: auditLogger,
  operationCapabilities: OPERATION_CAPABILITY_MAP,
};
