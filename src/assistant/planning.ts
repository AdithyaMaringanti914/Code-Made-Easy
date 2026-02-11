import type { AssistantContextSnapshot, ExecutionPlan, ExecutionRequest, ResultVerification, TaskPlanner, ResultVerifier } from './types';

const createId = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

export class MockTaskPlanner implements TaskPlanner {
  async plan(request: ExecutionRequest, context: AssistantContextSnapshot): Promise<ExecutionPlan> {
    const summary = `Plan for: ${request.prompt}`;
    const contextHint = context.projectName ? `Project ${context.projectName}` : 'No project context';
    return {
      plannerId: 'mock-planner',
      steps: [
        {
          id: createId(),
          type: 'message',
          description: `${summary}. ${contextHint}.`,
        },
      ],
    };
  }
}

export class MockResultVerifier implements ResultVerifier {
  async verify(): Promise<ResultVerification> {
    return { verified: true };
  }
}
