import type { RtcCredentials } from './vidu.ts'

export type CompanionPhase = 'idle' | 'connecting' | 'live' | 'error'
export type CompanionMode = 'vidu' | 'voice'

export interface CompanionState {
  readonly sessionId: string
  /** True when at least one call mode has everything it needs. */
  readonly configured: boolean
  readonly voiceReady: boolean
  readonly viduReady: boolean
  readonly mode: CompanionMode | null
  readonly phase: CompanionPhase
  readonly speaking: boolean
  /** True between a user message and the first spoken audio of the reply. */
  readonly thinking: boolean
  readonly voiceId: string
  readonly rtc: RtcCredentials | null
  readonly billed: number | null
  readonly error: string | null
}
