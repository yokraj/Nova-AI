import { SwarmHandoffRecord, SwarmMessage, SwarmMessageType } from '../types/swarm';

export class SwarmCommunicator {
  private messageHistory: SwarmMessage[] = [];
  private handoffHistory: SwarmHandoffRecord[] = [];

  reset(): void {
    this.messageHistory = [];
    this.handoffHistory = [];
  }

  sendMessage(
    senderAgentId: string,
    senderAgentName: string,
    type: SwarmMessageType,
    content: string,
    receiverAgentId?: string,
    payload?: any
  ): SwarmMessage {
    const msg: SwarmMessage = {
      messageId: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      senderAgentId,
      senderAgentName,
      receiverAgentId,
      type,
      content,
      payload,
    };
    this.messageHistory.push(msg);
    return msg;
  }

  sendHandoff(
    input: Omit<SwarmHandoffRecord, 'handoffId' | 'timestamp'>
  ): SwarmHandoffRecord {
    const record: SwarmHandoffRecord = {
      ...input,
      handoffId: `handoff-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
    };
    this.handoffHistory.push(record);
    this.sendMessage(
      record.fromAgentId,
      record.fromAgentName,
      'AGENT_HANDOFF',
      `Handed off verified output from task "${record.sourceTaskId}" to task "${record.targetTaskId}" (${record.toAgentName}).`,
      record.toAgentId,
      {
        handoffId: record.handoffId,
        sourceTaskId: record.sourceTaskId,
        targetTaskId: record.targetTaskId,
        verified: record.verified,
        truncated: record.truncated,
        outputSummary: record.outputSummary,
      }
    );
    return record;
  }

  getMessages(): SwarmMessage[] {
    return [...this.messageHistory];
  }

  getHandoffs(): SwarmHandoffRecord[] {
    return [...this.handoffHistory];
  }
}
