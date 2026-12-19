/** P35-T39: Agentenwissen braucht einen eindeutigen Namen als Pfadsegment. */
export function istSkillAgentName(name: unknown): name is string {
  return typeof name === 'string' && name.trim() === name && name.length > 0
    && !/^(?:undefined|null|\.{1,2})$/i.test(name)
    && !/[\\/\u0000-\u001f\u007f]/.test(name);
}
