import {
    EntityComponentTypes, EquipmentSlot, GameMode,
    ItemComponentTypes, system,
    type ItemStack, type Player, type PlayerInteractWithBlockBeforeEvent,
} from "@minecraft/server"
import { RUNTIME } from "../_store"
import { cache, checkPerm } from "../lib"
const { DEBUG } = RUNTIME

export const reportedHand = (event: object): EquipmentSlot.Mainhand | EquipmentSlot.Offhand | undefined => {
    const slot = (event as { handSlot?: unknown }).handSlot
    if (slot === "Mainhand") return EquipmentSlot.Mainhand
    if (slot === "Offhand") return EquipmentSlot.Offhand
    return undefined
}

const properties = (item: ItemStack) => JSON.stringify({
    name: item.nameTag, lore: item.getRawLore(), lock: item.lockMode, keep: item.keepOnDeath,
    damage: item.getComponent(ItemComponentTypes.Durability)?.damage,
    color: item.getComponent(ItemComponentTypes.Dyeable)?.color,
    potion: item.getComponent(ItemComponentTypes.Potion)?.potionEffectType.id,
    delivery: item.getComponent(ItemComponentTypes.Potion)?.potionDeliveryType.id,
    enchants: item.getComponent(ItemComponentTypes.Enchantable)?.getEnchantments().map(e => [e.type.id, e.level]).sort(),
    dynamic: item.getDynamicPropertyIds().sort().map(id => [id, item.getDynamicProperty(id)]),
})

// non-stackable
export const sameItem = (a?: ItemStack, b?: ItemStack): boolean => {
    if (!a || !b) return a === b
    if (a.typeId !== b.typeId || a.amount !== b.amount) return false
    if (a.isStackableWith(b)) return true
    return !a.isStackable && !b.isStackable && properties(a) === properties(b)
}

export interface HandContext {
    readonly slot: EquipmentSlot.Mainhand | EquipmentSlot.Offhand
    readonly hand: "main" | "off"
    readonly hotbar: number
    valid(): boolean
    read(): ItemStack | undefined
    write(item?: ItemStack): boolean
}

export const captureHand = (
    player: Player, item: ItemStack | undefined,
    slot: EquipmentSlot.Mainhand | EquipmentSlot.Offhand,
): HandContext | undefined => {
    try {
        const equ = player.getComponent(EntityComponentTypes.Equippable)
        if (!equ || !sameItem(equ.getEquipment(slot), item)) return
        const expected = item?.clone()
        const hotbar = player.selectedSlotIndex
        const dimension = player.dimension.id
        const current = () => player.getComponent(EntityComponentTypes.Equippable)?.getEquipment(slot)
        const valid = () => {
            try {
                return player.isValid &&
                    player.dimension.id === dimension &&
                    (slot !== EquipmentSlot.Mainhand || player.selectedSlotIndex === hotbar) &&
                    sameItem(current(), expected)
            } catch { return false }
        }

        return {
            slot, hand: slot === EquipmentSlot.Mainhand ? "main" : "off", hotbar, valid,
            read: () => valid() ? current() : undefined,
            write: next => {
                if (!valid()) return false
                try { return player.getComponent(EntityComponentTypes.Equippable)!.setEquipment(slot, next?.typeId === "minecraft:air" ? undefined : next) }
                catch { return false }
            },
        }
    } catch { return undefined }
}

export const interactionHand = (event: PlayerInteractWithBlockBeforeEvent): HandContext | undefined => {
    const { player, itemStack } = event
    const reported = reportedHand(event)
    if (reported) return captureHand(player, itemStack, reported)
    if ((event as { handSlot?: unknown }).handSlot !== undefined) return
    return captureHand(player, itemStack, EquipmentSlot.Mainhand)
        ?? captureHand(player, itemStack, EquipmentSlot.Offhand)
}

type Claim = { tick: number, pending: boolean }
const claims = new Map<string, Claim>()
export const interaction_playerLeave = (id: string) => claims.delete(id)
export const cancelClaimedInteraction = (event: PlayerInteractWithBlockBeforeEvent) => {
    const claim = claims.get(event.player.id)
    if (claim && (claim.pending || claim.tick === system.currentTick)) event.cancel = true
}

export const deferInteraction = (
    event: PlayerInteractWithBlockBeforeEvent,
    callback: (hand: HandContext, current: ItemStack | undefined) => void,
    delay = 0,
): boolean => {
    if (event.cancel) return false
    const hand = interactionHand(event)
    if (!hand) return false
    const { player, block } = event
    const { permutation, isWaterlogged, dimension, location } = block
    const states = permutation.getAllStates()
    const tick = system.currentTick
    const prior = claims.get(player.id)
    event.cancel = true

    if (prior && (prior.pending || prior.tick === tick)) return false
    const claim = { tick, pending: true }
    claims.set(player.id, claim)
    const run = () => {
        try {
            if (claims.get(player.id) !== claim || !hand.valid()) return
            const mode = cache.getPlayer(player, 'gameMode')
            if (mode !== GameMode.Survival && mode !== GameMode.Creative) return
            if (!checkPerm(player)) return
            const { location: pos } = player
            if (player.dimension.id !== dimension.id || (pos.x - location.x) ** 2 + (pos.y - location.y) ** 2 + (pos.z - location.z) ** 2 > 64) return
            if (!block.isValid || !block.permutation.matches(permutation.type.id, states) || block.isWaterlogged !== isWaterlogged) return
            callback(hand, hand.read())
        } catch (e) { if (DEBUG) console.warn(`[QoF interaction] ${e}`) }
        finally { claim.pending = false }
    }
    if (delay > 0) system.runTimeout(run, delay)
    else system.run(run)
    return true
}
