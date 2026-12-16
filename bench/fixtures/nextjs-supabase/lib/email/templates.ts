export interface RenderedEmail {
  subject: string
  text: string
}

export interface WelcomePayload {
  email: string
}

export function renderWelcome(p: WelcomePayload): RenderedEmail {
  return {
    subject: 'Welcome to Notes',
    text: `Hi ${p.email},\n\nCreate your first project to start taking notes.\n`,
  }
}

/** Template name -> renderer. The sender looks templates up here by the outbox row's name. */
export const templates = {
  welcome: renderWelcome,
} as const

export type TemplateName = keyof typeof templates
