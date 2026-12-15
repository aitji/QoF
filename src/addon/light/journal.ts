export type LightPosition = { dim: string, x: number, y: number, z: number }
export type LightRecord = { kind: 'qof' | 'vanilla', placedLevel: number, isWater: boolean }
export const JOURNAL_PREFIX = 'qof:dl|' // dl=dynamic light

type Page = { values: Map<number, number>, saved: Map<number, number>, text?: string }
const address = (pos: LightPosition) => {
    const x = Math.floor(pos.x / 16),
        y = Math.floor(pos.y / 16),
        z = Math.floor(pos.z / 16)

    return {
        id: `${JOURNAL_PREFIX}${pos.dim}|${x.toString(36)}|${y.toString(36)}|${z.toString(36)}`,
        slot: (pos.x - x * 16) + (pos.z - z * 16) * 16 + (pos.y - y * 16) * 256
    }
}

const encode = (r: LightRecord) => r.placedLevel + (r.kind === 'vanilla' ? 16 : 0) + (r.isWater ? 32 : 0)
const decode = (v: number): LightRecord => ({ placedLevel: v % 16, kind: v & 16 ? 'vanilla' : 'qof', isWater: !!(v & 32) })
export class LightJournal {
    private page = new Map<string, Page>()
    private dirt = new Set<string>()
    constructor(private write: (id: string, value: string | undefined) => void) { }

    set(pos: LightPosition, record?: LightRecord) {
        const { id, slot } = address(pos)
        let page = this.page.get(id)
        if (!page) {
            if (!record) return
            this.page.set(id, page = { values: new Map(), saved: new Map() })
        }

        const val = record && encode(record)
        if (page.values.get(slot) === val) return
        if (val === undefined) page.values.delete(slot)
        else page.values.set(slot, val)

        this.dirt.add(id)
    }

    isSaved(pos: LightPosition, record?: LightRecord) {
        const { id, slot } = address(pos)
        return this.page.get(id)?.saved.get(slot) === (record && encode(record))
    }

    flush(onError: (error: unknown) => void) {
        for (const id of this.dirt) {
            const page = this.page.get(id)!
            const text = page.values.size
                ? [...page.values]
                    .sort(([a], [b]) => a - b)
                    .map(([slot, value]) =>
                        (slot * 64 + value)
                            .toString(36)
                            .padStart(4, '0')
                    ).join('')
                : undefined

            try {
                if (text !== page.text) this.write(id, text)
                page.saved = new Map(page.values)
                page.text = text
                this.dirt.delete(id)
                if (!page.values.size) this.page.delete(id)
            } catch (error) { onError(error) }
        }
    }

    load(id: string, text: unknown): (LightPosition & LightRecord)[] {
        if (
            !id.startsWith(JOURNAL_PREFIX) ||
            typeof text !== 'string' ||
            text.length > 16384 ||
            text.length % 4 ||
            !/^[0-9a-z]*$/.test(text)
        ) return []

        const parts = id.slice(JOURNAL_PREFIX.length).split('|')
        if (
            parts.length !== 4 ||
            !parts[0] ||
            !parts.slice(1).every(n => /^-?[0-9a-z]+$/.test(n))
        ) return []

        const [x, y, z] = parts.slice(1).map(n => parseInt(n, 36) * 16)
        if (![x, y, z].every(Number.isSafeInteger)) return []

        const val = new Map<number, number>()
        const rec: (LightPosition & LightRecord)[] = []
        for (let i = 0; i < text.length; i += 4) {
            const code = parseInt(text.slice(i, i + 4), 36)
            const slot = Math.floor(code / 64)
            if (slot >= 4096 || val.has(slot)) return []

            val.set(slot, code % 64)
            rec.push({
                dim: parts[0],
                x: x + slot % 16,
                y: y + Math.floor(slot / 256),
                z: z + Math.floor(slot / 16) % 16, ...decode(code % 64)
            })
        }

        this.page.set(id, { values: val, saved: new Map(val), text })
        return rec
    }
}
