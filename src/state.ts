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
  readonly voiceId: string
  readonly rtc: RtcCredentials | null
  readonly billed: number | null
  readonly error: string | null
}
