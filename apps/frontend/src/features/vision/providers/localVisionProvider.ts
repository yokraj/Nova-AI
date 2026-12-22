import { VisionProvider } from './visionProvider';
import { VisionObservation } from '../types/visionObservation';
import { VisionTarget } from '../types/visionTarget';
import { VisionRequest } from '../types/visionRequest';
import { VisionResult } from '../types/visionResult';
import { promptInjectionGuard } from '../../ai-runtime/security/promptInjectionGuard';
import { NativeBridgeClient } from '../../native-bridge/client/nativeBridgeClient';
import { NativeBridgeRequest } from '../../native-bridge/types/nativeBridgeRequest';

export interface LocalVisionConfig {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  temperature: number;
  maxTokens: number;
  enabled: boolean;
}

interface OllamaGenerateResponse {
  model?: string;
  response?: string;
  done?: boolean;
  total_duration?: number;
  eval_duration?: number;
}

function stripDataUrlPrefix(imageSource: string): string {
  const commaIdx = imageSource.indexOf(',');
  if (imageSource.startsWith('data:') && commaIdx !== -1) {
    return imageSource.slice(commaIdx + 1).trim();
  }
  return imageSource.trim();
}

export class LocalVisionProvider implements VisionProvider {
  providerName = 'LOCAL_VISION_PROVIDER';
  private config: LocalVisionConfig = {
    baseUrl: 'http://127.0.0.1:11434',
    model: 'moondream:latest',
    timeoutMs: 15000,
    temperature: 0.1,
    maxTokens: 1024,
    enabled: true,
  };

  private nativeClient = new NativeBridgeClient();

  constructor(config?: Partial<LocalVisionConfig>) {
    if (config) {
      this.config = { ...this.config, ...config };
    }
  }

  private getOllamaRootUrl(): string {
    return this.config.baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
  }

  async isAvailable(): Promise<boolean> {
    if (!this.config.enabled) return false;
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${this.getOllamaRootUrl()}/api/tags`, { signal: controller.signal });
      clearTimeout(id);
      return res.ok;
    } catch {
      return false;
    }
  }

  private async queryMoondream(base64Image: string, prompt: string): Promise<OllamaGenerateResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const res = await fetch(`${this.getOllamaRootUrl()}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.model,
          prompt,
          images: [base64Image],
          stream: false,
          options: {
            temperature: this.config.temperature,
            num_predict: this.config.maxTokens,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Ollama ${this.config.model} returned HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      return (await res.json()) as OllamaGenerateResponse;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseTargetsFromText(rawText: string): { targets: VisionTarget[]; sanitizedText: string; sensitive: boolean; redactedFields: string[] } {
    const sanitized = promptInjectionGuard.assessAndSanitize(rawText);
    const cleanText = sanitized.sanitizedText || rawText;

    // Best-effort extraction if moondream emitted JSON array of controls
    const parsedTargets: VisionTarget[] = [];
    const jsonMatch = cleanText.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      try {
        const candidate = JSON.parse(jsonMatch[0]);
        if (Array.isArray(candidate)) {
          candidate.forEach((item: any, idx: number) => {
            if (item && typeof item === 'object' && (item.label || item.text || item.name)) {
              const label = String(item.label || item.name || item.text);
              const tCheck = promptInjectionGuard.assessAndSanitize(label);
              parsedTargets.push({
                id: `target-${idx + 1}`,
                label: tCheck.sanitizedText || label,
                type: (['BUTTON', 'INPUT', 'MENU', 'LINK', 'TEXT', 'WINDOW', 'ICON', 'UNKNOWN'].includes(String(item.type).toUpperCase())
                  ? String(item.type).toUpperCase()
                  : 'UNKNOWN') as VisionTarget['type'],
                text: typeof item.text === 'string' ? promptInjectionGuard.assessAndSanitize(item.text).sanitizedText : tCheck.sanitizedText,
                confidence: typeof item.confidence === 'number' ? item.confidence : 0.85,
                actionable: Boolean(item.actionable ?? true),
                boundingBox: item.boundingBox,
              });
            }
          });
        }
      } catch {
        // Fallback to plain description summary target below when model output is prose
      }
    }

    return {
      targets: parsedTargets,
      sanitizedText: cleanText,
      sensitive: !sanitized.safe,
      redactedFields: sanitized.detectedPatterns || [],
    };
  }

  async observeScreen(): Promise<VisionObservation> {
    let activeApp = 'Windows Workspace';
    let activeTitle = 'Desktop';
    let inlineBase64: string | undefined;

    const req: NativeBridgeRequest = {
      requestId: `cap-${Date.now()}`,
      capability: 'SYSTEM_CONTROL',
      action: 'CAPTURE_SCREENSHOT',
      target: { rawTarget: 'primary-display' },
      parameters: {},
      authorization: {
        userId: 'user',
        riskLevel: 'LOW',
        sessionToken: '',
      },
      timestamp: new Date().toISOString(),
    };

    const capRes = await this.nativeClient.executeNative(req);
    if (capRes.status !== 'COMPLETED' || !capRes.resultData) {
      throw new Error(capRes.errorReason || capRes.message || 'Screen capture failed or unauthorized.');
    }

    const screenWidth = capRes.resultData.width || 1920;
    const screenHeight = capRes.resultData.height || 1080;
    const screenshotPath = capRes.resultData.filePath || capRes.resultData.screenshotPath;
    if (capRes.resultData.activeWindow) {
      activeApp = capRes.resultData.activeWindow.processName || activeApp;
      activeTitle = capRes.resultData.activeWindow.title || activeTitle;
    }
    const rawData = capRes.resultData as Record<string, any>;
    if (typeof rawData.imageBase64 === 'string' && rawData.imageBase64.length > 0) {
      inlineBase64 = rawData.imageBase64;
    }

    if (inlineBase64) {
      const obs = await this.analyzeImage(inlineBase64);
      return {
        ...obs,
        width: screenWidth,
        height: screenHeight,
        activeApplication: activeApp,
        activeWindowTitle: activeTitle,
        metadata: {
          ...obs.metadata,
          screenshotPath,
        },
      };
    }

    return {
      id: `obs-vision-${Date.now()}`,
      timestamp: new Date().toISOString(),
      source: { type: 'SCREEN', sourceId: 'primary-display', permission: 'GRANTED' },
      width: screenWidth,
      height: screenHeight,
      activeApplication: activeApp,
      activeWindowTitle: activeTitle,
      textExtracted: undefined,
      detectedTargets: [],
      confidenceScore: 1.0,
      containsSensitiveData: false,
      metadata: {
        model: this.config.model,
        screenshotPath,
      },
    };
  }

  async analyzeImage(imageSource: string): Promise<VisionObservation> {
    if (!imageSource || !imageSource.trim()) {
      throw new Error('analyzeImage requires a non-empty base64 or data URL imageSource.');
    }

    const cleanB64 = stripDataUrlPrefix(imageSource);
    const prompt =
      'Describe what is shown in this screenshot concisely, list any readable text, and note visible interactive controls.';

    const ollamaRes = await this.queryMoondream(cleanB64, prompt);
    const rawResponse = (ollamaRes.response || '').trim();
    if (!rawResponse) {
      throw new Error(`Ollama model ${this.config.model} returned an empty vision description.`);
    }

    const { targets, sanitizedText, sensitive, redactedFields } = this.parseTargetsFromText(rawResponse);

    return {
      id: `obs-vision-${Date.now()}`,
      timestamp: new Date().toISOString(),
      source: { type: 'SCREEN', sourceId: 'primary-display', permission: 'GRANTED' },
      width: 0,
      height: 0,
      textExtracted: sanitizedText,
      detectedTargets: targets,
      confidenceScore: 0.9,
      containsSensitiveData: sensitive,
      redactedFields,
      metadata: {
        model: ollamaRes.model || this.config.model,
        totalDurationNs: ollamaRes.total_duration,
      },
    };
  }

  async detectTargets(observation: VisionObservation): Promise<VisionTarget[]> {
    return observation.detectedTargets || [];
  }

  async executeAction(request: VisionRequest): Promise<VisionResult> {
    // High risk actions always require approval regardless of vision confidence
    if (request.riskLevel === 'HIGH' || request.riskLevel === 'CRITICAL') {
      return {
        requestId: request.requestId,
        action: request.action,
        status: 'AWAITING_APPROVAL',
        success: false,
        verification: 'UNVERIFIED',
        message: `High risk visual action "${request.action}" requires explicit user approval regardless of vision confidence.`,
        durationSeconds: 0.1,
        timestamp: new Date().toISOString(),
      };
    }

    const startedAt = Date.now();
    const inlineImage =
      typeof request.parameters?.imageBufferBase64 === 'string'
        ? request.parameters.imageBufferBase64
        : undefined;

    const obs = inlineImage ? await this.analyzeImage(inlineImage) : await this.observeScreen();
    const durationSeconds = (Date.now() - startedAt) / 1000;

    if (request.action === 'DESCRIBE_SCREEN' || request.action === 'OBSERVE_SCREEN' || request.action === 'EXTRACT_TEXT') {
      return {
        requestId: request.requestId,
        action: request.action,
        status: 'COMPLETED',
        success: true,
        observation: obs,
        verification: 'TARGET_VERIFIED',
        message: obs.textExtracted || `Observed screen (${obs.width}x${obs.height}).`,
        durationSeconds,
        timestamp: new Date().toISOString(),
      };
    }

    const query = (request.targetDescription || '').toLowerCase();
    const target = obs.detectedTargets.find(
      (t) =>
        (query && t.label.toLowerCase().includes(query)) ||
        (query && t.text && t.text.toLowerCase().includes(query))
    );

    if (!target || target.confidence < 0.5) {
      return {
        requestId: request.requestId,
        action: request.action,
        status: 'FAILED',
        success: false,
        observation: obs,
        verification: 'UNVERIFIED',
        message: 'Visual action failed: no verified target met minimum confidence threshold.',
        errorReason: target
          ? `Target confidence ${target.confidence} is below minimum safe threshold (0.50). Action blocked.`
          : `Target "${request.targetDescription || 'unspecified'}" not found in vision observation.`,
        durationSeconds,
        timestamp: new Date().toISOString(),
      };
    }

    const bbox = target.boundingBox || { x: 0, y: 0, width: 0, height: 0 };
    const cx = bbox.x + bbox.width / 2;
    const cy = bbox.y + bbox.height / 2;

    return {
      requestId: request.requestId,
      action: request.action,
      status: 'COMPLETED',
      success: true,
      observation: obs,
      verification: 'TARGET_VERIFIED',
      message: `Visual target "${target.label}" resolved at (${cx}, ${cy}) with ${(target.confidence * 100).toFixed(0)}% confidence.`,
      durationSeconds,
      timestamp: new Date().toISOString(),
    };
  }
}
