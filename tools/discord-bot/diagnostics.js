// Code-owned event definitions are shared with the .NET supervisor at build time.
import fs from 'node:fs'
import path from 'node:path'
import definitions from './diagnostic-events.json' with { type: 'json' }

function validField(type, value) {
  switch (type) {
    case 'bool': return typeof value === 'boolean'
    case 'count': return Number.isSafeInteger(value) && value >= 0 && value <= 2147483647
    case 'status': return value === null || (Number.isInteger(value) && value >= 100 && value <= 599)
    default: return false
  }
}

export function serializeDiagnostic(event, fields = {}) {
  if (typeof event !== 'string' || !Object.hasOwn(definitions, event)) return null
  const schema = definitions[event].fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null
  if (Object.keys(fields).length !== Object.keys(schema).length) return null
  const projected = {}
  for (const [name, type] of Object.entries(schema)) {
    if (!Object.hasOwn(fields, name) || !validField(type, fields[name])) return null
    projected[name] = fields[name]
  }
  return JSON.stringify({ version: 1, event, fields: projected })
}

export function createDiagnosticLogger({ directory = process.cwd(), output = console } = {}) {
  return function emit(event, fields) {
    const serialized = serializeDiagnostic(event, fields)
    if (!serialized) {
      output.warn(serializeDiagnostic('discord.diagnostic.rejected'))
      return false
    }
    const definition = definitions[event]
    const sink = definition.level === 'error' ? 'error' : definition.level === 'warning' ? 'warn' : 'log'
    output[sink](serialized)
    if (definition.file) {
      const file = definition.file === 'session' ? 'bot-session.log' : 'bot-search-errors.log'
      try {
        fs.appendFileSync(path.join(directory, file), new Date().toISOString() + ' ' + serialized + '\n')
      } catch {
        output.warn(serializeDiagnostic('discord.diagnostic.file_failed'))
      }
    }
    return true
  }
}

export const emitDiagnostic = createDiagnosticLogger()
