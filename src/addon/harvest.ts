import { captureHand } from "../core/interaction"
import {
    type Block, type Dimension, type Player,
    type PlayerBreakBlockBeforeEvent, type PlayerBreakBlockAfterEvent, type Vector3,
    BlockPermutation, EquipmentSlot, ItemComponentTypes,
    ItemStack, EntityComponentTypes
} from "@minecraft/server"
import { applyItemDamage, checkRandom, consumeOffhand, debug, getInv, getHeld, isCreative, pickupCooldown, reduceItem, tryRemove, RUNTIME, sumLoc, swing } from "../lib"
const { HARVEST: { LOSS_SEED, PLANT_LEVEL, DURABILITY, COCOA_VALID_LOGS, COCOA_DIRECTIONS, STEM } } = RUNTIME

type Crop = (typeof PLANT_LEVEL)[string]
const COCOA_ID = 'minecraft:cocoa'
const COCOA: Crop = { level: 2, seed: 'minecraft:cocoa_beans' }
export const SEED_TO_PLANT: Record<string, string> = Object.fromEntries(
    Object.entries(PLANT_LEVEL).map(([plant, { seed }]) => [seed, plant])
)

export const resolveCocoaPermutation = (block: Block, originalDir: number) => {
    const { location, dimension } = block

    const hasLog = (dir: number) => {
        const { x, z } = COCOA_DIRECTIONS[dir]
        const neighbour = dimension.getBlock({ x: location.x + x, y: location.y, z: location.z + z })
        return COCOA_VALID_LOGS.has(neighbour?.typeId ?? '')
    }

    const dir = hasLog(originalDir)
        ? originalDir
        : COCOA_DIRECTIONS.find(d => hasLog(d.dir))?.dir ?? originalDir // :sadge: o(n)

    return BlockPermutation.resolve(COCOA_ID, { direction: dir, age: 0 })
}

const takeOffhandSeed = (player: Player, seed: string) => {
    if (!RUNTIME.OFFHAND_COMPATIBILITY) return false
    const offhand = getHeld(player, EquipmentSlot.Offhand)
    if (offhand?.typeId !== seed) return false

    if (!consumeOffhand(player, offhand)) return false
    swing(player, 'off')
    return true
}

const takeInvSeed = (player: Player, seed: string) => {
    const container = getInv(player)?.container
    const slot = container?.find(new ItemStack(seed, 1))
    if (!container || slot === undefined) return false

    const stack = container.getItem(slot)!
    container.setItem(slot, stack.amount > 1 ? reduceItem(stack) : undefined)
    return true
}

// seed dropped from crop
const takeDropSeed = (dimension: Dimension, location: Vector3, seed: string) => {
    const center = { x: location.x + .5, y: location.y, z: location.z + .5 }

    for (const drop of dimension.getEntities({ type: 'minecraft:item', maxDistance: 2, location: center })) {
        if (!drop.isValid) continue
        const stack = drop.getComponent(EntityComponentTypes.Item)?.itemStack
        if (!stack || stack.typeId !== seed) continue

        let rest
        try {
            if (stack.amount > 1) rest = dimension.spawnItem(reduceItem(stack), drop.location)
            try { drop.remove() }
            catch {
                rest?.remove()
                continue
            }
        } catch { continue }
        if (rest) {
            try { pickupCooldown(rest) } catch { }
        }
        return true
    }
    return false
}

export const harvest_playerBreakBlock = (data: PlayerBreakBlockBeforeEvent) => {
    const { player, itemStack, block } = data
    if (!itemStack || isCreative(player)) return
    if (STEM.has(block.typeId) && !player.isSneaking) return data.cancel = true

    const isHoe = itemStack.typeId.endsWith("_hoe")
    const isAxe = itemStack.typeId.endsWith("_axe")
    if (!isHoe && !isAxe) return

    const { typeId } = block
    const isCocoa = typeId === COCOA_ID
    if (isAxe && !isCocoa) return

    const crop = isCocoa ? COCOA : PLANT_LEVEL[typeId]
    if (!crop) return

    const { permutation } = block
    const growth = (permutation.getState("growth") ?? permutation.getState("age")) as number | undefined
    if (!growth || growth < crop.level) {
        if (!player.isSneaking) data.cancel = true // not growth
        return
    }

}

export const harvest_playerBreakBlockAfter = (data: PlayerBreakBlockAfterEvent) => {
    const { player, block: target, brokenBlockPermutation: permutation, itemStackBeforeBreak: before, itemStackAfterBreak: after } = data
    if (!before || !after || isCreative(player) || !target.isAir) return
    const hand = captureHand(player, after, EquipmentSlot.Mainhand)
    if (!hand) return
    const typeId = permutation.type.id
    const isCocoa = typeId === COCOA_ID
    if (!before.typeId.endsWith('_hoe') && !(isCocoa && before.typeId.endsWith('_axe'))) return
    const crop = isCocoa ? COCOA : PLANT_LEVEL[typeId]
    if (!crop) return
    const growth = (permutation.getState('growth') ?? permutation.getState('age')) as number | undefined
    if (growth === undefined || growth < crop.level) return
    const { dimension, location } = target
    const originalDir = (permutation.getState('direction') ?? 0) as number

    if (DURABILITY && before.getComponent(ItemComponentTypes.Durability)?.damage ===
        after.getComponent(ItemComponentTypes.Durability)?.damage) {
        const current = hand.read()
        if (!current) return
        const worn = applyItemDamage(player, current.clone())
        if (worn.changed && !hand.write(worn.item)) return
    }
    const offhandId = isCocoa || !RUNTIME.OFFHAND_COMPATIBILITY ? undefined : getHeld(player, EquipmentSlot.Offhand)?.typeId
    const swap = offhandId ? SEED_TO_PLANT[offhandId] : undefined
    const plantId = swap ?? typeId
    const plantSeed = swap ? offhandId! : crop.seed
    const { harvested, harvested_state } = crop

    const next = harvested && !swap
        ? BlockPermutation.resolve(plantId, { [harvested_state!]: harvested })
        : plantId === COCOA_ID
            ? resolveCocoaPermutation(target, originalDir)
            : BlockPermutation.resolve(plantId)

    const hasSeed = !LOSS_SEED || takeOffhandSeed(player, plantSeed) ||
        takeDropSeed(dimension, location, plantSeed) || takeInvSeed(player, plantSeed)

    if (!hasSeed) {
        dimension.spawnParticle('minecraft:villager_angry',
            sumLoc(location, {
                x: checkRandom([.4, .7]),
                y: checkRandom([.2, .6]),
                z: checkRandom([.4, .7])
            })
        )
        return
    }
    target.setPermutation(next)
}
