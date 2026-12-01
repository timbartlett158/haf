import { NextRequest, NextResponse } from 'next/server';
import { Type } from '@google/genai';
import { GEMINI_MODEL, getGeminiClient } from '@/lib/gemini';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      errorLog,
      recentLogs = [],
      deviceContext,
      activeModule,
    } = body as {
      errorLog?: string;
      recentLogs?: string[];
      deviceContext?: Record<string, unknown>;
      activeModule?: string;
    };

    if (!errorLog || typeof errorLog !== 'string' || !errorLog.trim()) {
      return NextResponse.json(
        { error: 'An error log or stderr trace is required for diagnosis.' },
        { status: 400 }
      );
    }

    const ai = getGeminiClient();

    const prompt = [
      `Analyze the following Linux Android hardware/flashing error and provide an accurate systems-engineering diagnosis.`,
      `Active Module: ${activeModule || 'general'}`,
      deviceContext ? `Target Device Context: ${JSON.stringify(deviceContext)}` : '',
      recentLogs.length > 0 ? `Recent Preceding Log Lines:\n${recentLogs.slice(-8).join('\n')}` : '',
      `Primary Fault / Stderr Line:\n${errorLog}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are a senior Linux kernel, Android platform, and embedded USB systems engineer specializing in heimdall, adb, fastboot, libusb, udev, AVB2.0/vbmeta, dynamic partitions (fastbootd/super), and boot.img compilation. Be concise, concrete, and technically exact. Never fabricate flags.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: '1-sentence concise summary of what failed.',
            },
            rootCause: {
              type: Type.STRING,
              description: 'Detailed technical root cause explaining protocol/USB/partition/kernel mechanics.',
            },
            subsystem: {
              type: Type.STRING,
              description: 'Affected subsystem (e.g., libusb/udev, fastbootd, Heimdall Loke, AVB2.0, Kconfig).',
            },
            severity: {
              type: Type.STRING,
              description: 'One of LOW, MEDIUM, HIGH, CRITICAL.',
            },
            remediationSteps: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Ordered concrete engineering steps to resolve the fault.',
            },
            suggestedCommands: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  command: { type: Type.STRING },
                  purpose: { type: Type.STRING },
                  risk: { type: Type.STRING, description: 'One of SAFE, ELEVATED, DESTRUCTIVE.' },
                },
              },
              description: 'Exact runnable Linux CLI commands to inspect or fix the problem.',
            },
            safetyWarning: {
              type: Type.STRING,
              description: 'Explicit brick/data-loss caution if applicable, or empty string if none.',
            },
          },
          required: [
            'summary',
            'rootCause',
            'subsystem',
            'severity',
            'remediationSteps',
            'suggestedCommands',
            'safetyWarning',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    return NextResponse.json({ diagnosis: parsed });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to run Gemini diagnostics.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
