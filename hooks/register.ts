import type { Register } from 'claude-code'

// Adds the lead instructions (lead.md) to the end of the main session's system prompt.
export const register: Register = (on) => {
  let lead: string | undefined

  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    // Not for teammates or --bare sessions: they have their own prompt.
    if (e.traits.includes('teammate') || e.traits.includes('bare')) return result
    if (lead === undefined) {
      const raw = await $.fs.read(`${$.plugin.root}/lead.md`)
      lead = (typeof raw === 'string' ? raw : '').split('{{root}}').join($.plugin.root)
    }
    if (!lead) return result
    return {
      sections: [...result.sections, { id: 'team-kit:lead', text: lead, scope: 'session' as const }],
    }
  })
}
