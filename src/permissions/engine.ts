import {
  OPERATION_CAPABILITY_MAP,
  type CapabilityId,
  type OperationId,
  type PermissionAuditEvent,
  type PermissionDecision,
  type PermissionRequest,
  type PolicyHook,
  type RoleDefinition,
} from './domain';

export interface PermissionAuditExporter {
  publish: (event: PermissionAuditEvent) => void | Promise<void>;
  exportEvents?: (events: PermissionAuditEvent[]) => void | Promise<void>;
}

export interface PermissionAuditLogger {
  record: (event: PermissionAuditEvent) => void;
  list: () => PermissionAuditEvent[];
  subscribe: (listener: (event: PermissionAuditEvent) => void) => () => void;
  registerExporter: (exporter: PermissionAuditExporter) => void;
  removeExporter: (exporter: PermissionAuditExporter) => void;
  exportEvents: (exporter: PermissionAuditExporter) => void;
}

export class InMemoryPermissionAuditLogger implements PermissionAuditLogger {
  private events: PermissionAuditEvent[] = [];
  private listeners = new Set<(event: PermissionAuditEvent) => void>();
  private exporters = new Set<PermissionAuditExporter>();

  record(event: PermissionAuditEvent) {
    this.events.push(event);
    this.listeners.forEach((listener) => listener(event));
    this.exporters.forEach((exporter) => {
      const result = exporter.publish(event);
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).catch(() => undefined);
      }
    });
  }

  list() {
    return [...this.events];
  }

  subscribe(listener: (event: PermissionAuditEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  registerExporter(exporter: PermissionAuditExporter) {
    this.exporters.add(exporter);
  }

  removeExporter(exporter: PermissionAuditExporter) {
    this.exporters.delete(exporter);
  }

  exportEvents(exporter: PermissionAuditExporter) {
    const snapshot = this.list();
    const result = exporter.exportEvents ? exporter.exportEvents(snapshot) : snapshot.forEach((event) => exporter.publish(event));
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).catch(() => undefined);
    }
  }
}

export interface PermissionEngineApi {
  getRoleCapabilities: (roleId: string) => CapabilityId[];
  can: (roleId: string, capability: CapabilityId) => boolean;
  authorize: (request: PermissionRequest) => PermissionDecision;
  registerPolicy: (policy: PolicyHook) => void;
  removePolicy: (policyId: string) => void;
}

export class PermissionEngine implements PermissionEngineApi {
  private roleDefinitions: RoleDefinition[];
  private policyHooks: PolicyHook[] = [];
  private auditLogger: PermissionAuditLogger;

  constructor(roleDefinitions: RoleDefinition[], auditLogger: PermissionAuditLogger) {
    this.roleDefinitions = roleDefinitions;
    this.auditLogger = auditLogger;
  }

  getRoleCapabilities(roleId: string): CapabilityId[] {
    const role = this.roleDefinitions.find((definition) => definition.id === roleId);
    return role ? [...role.capabilityIds] : [];
  }

  can(roleId: string, capability: CapabilityId): boolean {
    return this.getRoleCapabilities(roleId).includes(capability);
  }

  registerPolicy(policy: PolicyHook) {
    this.policyHooks = [...this.policyHooks, policy];
  }

  removePolicy(policyId: string) {
    this.policyHooks = this.policyHooks.filter((policy) => policy.id !== policyId);
  }

  authorize(request: PermissionRequest): PermissionDecision {
    const required = this.resolveRequiredCapabilities(request.operation, request.requiredCapabilities);
    const identityMissing = Boolean(
      request.identityMissing ||
      !request.actorId ||
      !request.actorType ||
      !request.assignedRole,
    );

    if (identityMissing) {
      const decision: PermissionDecision = {
        granted: false,
        reason: 'missing_identity',
        matchedCapabilities: [],
      };
      const auditEvent: PermissionAuditEvent = {
        actorId: request.actorId || 'anonymous',
        actorType: request.actorType || 'anonymous',
        assignedRole: request.assignedRole || 'anonymous',
        identityMetadata: request.identityMetadata,
        source: request.source,
        contextIdentifier: request.contextIdentifier,
        executionChainId: request.executionChainId,
        operation: request.operation,
        target: request.target,
        result: 'denied',
        timestamp: new Date().toISOString(),
        matchedCapabilities: [],
        requiredCapabilities: required,
        reason: decision.reason,
      };
      this.auditLogger.record(auditEvent);
      return decision;
    }

    const roleCapabilities = this.getRoleCapabilities(request.assignedRole);
    const matched = required.filter((capability) => roleCapabilities.includes(capability));
    const hasAll = required.every((capability) => roleCapabilities.includes(capability));

    let decision: PermissionDecision = {
      granted: hasAll,
      reason: hasAll ? undefined : 'missing_capability',
      matchedCapabilities: matched,
    };
    let policyId: string | undefined;

    if (hasAll) {
      for (const policy of this.policyHooks) {
        const policyDecision = policy.evaluate(request, roleCapabilities);
        if (!policyDecision) continue;
        policyId = policy.id;
        if (!policyDecision.granted) {
          decision = { ...policyDecision, policyId };
          break;
        }
        decision = { ...policyDecision, policyId };
      }
    }

    const auditEvent: PermissionAuditEvent = {
      actorId: request.actorId,
      actorType: request.actorType,
      assignedRole: request.assignedRole,
      identityMetadata: request.identityMetadata,
      source: request.source,
      contextIdentifier: request.contextIdentifier,
      executionChainId: request.executionChainId,
      operation: request.operation,
      target: request.target,
      result: decision.granted ? 'granted' : 'denied',
      timestamp: new Date().toISOString(),
      matchedCapabilities: decision.matchedCapabilities ?? matched,
      requiredCapabilities: required,
      policyId,
      reason: decision.reason,
    };

    this.auditLogger.record(auditEvent);
    return decision;
  }

  private resolveRequiredCapabilities(operation: OperationId, override?: CapabilityId[]) {
    if (override && override.length > 0) return override;
    return OPERATION_CAPABILITY_MAP[operation] ?? [];
  }
}
