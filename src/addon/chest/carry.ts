import {
    DimensionTypes, EntityComponentTypes, EquipmentSlot, InputPermissionCategory, ItemLockMode, ItemStack, system, world,
    type Container, type Entity, type EntityDieAfterEvent, type Player, type PlayerSpawnAfterEvent, type RawText,
} from "@minecraft/server"
import { recoverInventory } from "./inventory"
import { cache, debug, getEqu, getHeld, getInv, isCreative, RUNTIME } from "../../lib"
const {
    APPLY_IMPULSE, CONTAINER_NAMETAG, DOUBLE_CHEST_SIZE,
    SLOWNESS_AMPLIFIER, SLOWNESS_DURATION, STORAGE,
    ENTITY_TYPE, MAX_DISPLAY, PLAYER_JUMP,
} = RUNTIME.CARRIED_CHEST

type CarryData = {
    selectedSlotIndex: number
    blockTypeId: string
    hand?: EquipmentSlot.Mainhand | EquipmentSlot.Offhand
    inventory?: { entityId: string, dimensionId: string }
}
type SavedCarryData = CarryData & { active?: true }
const carried = new Map<string, CarryData | null>()
const alerted = new Set<string>()

const JUMP_BLOCKS = new Set<string>([
    ...(PLAYER_JUMP.ALLOW_JUMP_IN_LAVA ? ['minecraft:lava', 'minecraft:flowing_lava'] : []),
    ...(PLAYER_JUMP.ALLOW_JUMP_IN_SCAFFOLDING ? ['minecraft:scaffolding'] : []),
    ...(PLAYER_JUMP.ALLOW_JUMP_IN_LADDER ? ['minecraft:ladder'] : []),
])

const reName = (typeId: string) => typeId.split(':')[1]
    .split('_')
    .map(w => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(' ')

export const carryData = (player: Player) => carried.get(player.id) ?? undefined
export const chest_loadCarry = (player: Player) => {
    if (carried.has(player.id)) return
    try {
        const raw = player.getDynamicProperty(STORAGE)
        carried.set(player.id, null)
        if (typeof raw !== 'string') return

        const saved: SavedCarryData | null = JSON.parse(raw)
        if (!saved) return
        if (saved.active === true) return carried.set(player.id, saved)

        // migration
        const legacyTag = 'carrying'
        if (player.hasTag(legacyTag)) {
            startCarry(player, saved)
            player.removeTag(legacyTag)
        } else player.setDynamicProperty(STORAGE, undefined)
    } catch (e) { debug(`§c[chest] could not read saved carry data: ${e}`) }
}

export const startCarry = (player: Player, data: CarryData, holdingEntity?: Entity) => {
    const tracked: CarryData = holdingEntity ? {
        ...data,
        inventory: {
            entityId: holdingEntity.id,
            dimensionId: holdingEntity.dimension.id
        }
    } : data
    player.setDynamicProperty(STORAGE, JSON.stringify({ ...tracked, active: true }))
    carried.set(player.id, tracked)
}

const clsCarry = (player: Player) => {
    player.setDynamicProperty(STORAGE, undefined)
    carried.set(player.id, null)
    alerted.delete(player.id)
}

export const forgetCarry = (id: string) => {
    carried.delete(id)
    alerted.delete(id)
}

export const clsChest = (player: Player) => {
    if (cache.getGameRule('keepInventory') === true) return

    const container = getInv(player).container!
    const { size } = container
    for (let i = 0; i < size; i++) {
        const item = container.getItem(i)
        if (!item || !item.nameTag) continue
        if (
            item?.nameTag === CONTAINER_NAMETAG &&
            item.lockMode === ItemLockMode.slot
        ) {
            container.setItem(i, undefined)
            break
        }
    }
}

export const chest_playerSpawn = ({ player, initialSpawn }: PlayerSpawnAfterEvent) => {
    if (initialSpawn) chest_loadCarry(player)
    // clsChest(player) // redundant
}
export const setJump = (player: Player, allow: boolean) => {
    if (!PLAYER_JUMP.NO_JUMP_HOLD_CHEST) return

    debug(`§7${player.name} jump=${allow}`)
    try { player.inputPermissions.setPermissionCategory(InputPermissionCategory.Jump, allow) }
    catch (e) { debug(`§7Can't set jump ${player.name} to ${allow}:§8 ${e}`) }
}

export const isCarryItem = (item?: ItemStack) => !!item && item.nameTag === CONTAINER_NAMETAG && item.lockMode === ItemLockMode.slot
const clsCarryItem = (player: Player, keepSlot?: number, keepOffhand = false) => {
    const equ = getEqu(player)
    if (RUNTIME.OFFHAND_COMPATIBILITY && !keepOffhand && isCarryItem(equ?.getEquipment(EquipmentSlot.Offhand))) equ.setEquipment(EquipmentSlot.Offhand, undefined)
    const inv = getInv(player)?.container
    if (!inv) return

    for (let i = 0; i < inv.size; i++) {
        if (i === keepSlot) continue
        if (isCarryItem(inv.getItem(i))) inv.setItem(i, undefined)
    }
}

// no longer carry
export const dropCarry = (player: Player) => {
    if (!RUNTIME.OFFHAND_COMPATIBILITY && carryData(player)?.hand === EquipmentSlot.Offhand) return
    try { clsCarryItem(player) }
    catch { }

    clsCarry(player)
    setJump(player, true)
}

export const spawnInv = (player: Player) => player.dimension.spawnEntity(ENTITY_TYPE as any, player.location)
const findLegacyInv = (player: Player) => {
    const { dimension, location } = player
    const query = { type: ENTITY_TYPE, name: player.name }
    const near = dimension.getEntities({ ...query, location, closest: 1 })
    if (near.length) return near[0]

    for (const { typeId } of DimensionTypes.getAll()) {
        if (typeId === dimension.id) continue
        const found = cache.getCachedDimension(typeId)?.getEntities(query)[0]
        if (found) return found
    }
}

export const findInv = (player: Player) => {
    const data = carryData(player)
    if (!data) return

    if (!data.inventory) {
        const found = findLegacyInv(player)
        if (found) startCarry(player, data, found)
        return found
    }

    const { entityId, dimensionId } = data.inventory
    try {
        const entity = world.getEntity(entityId)
        if (entity?.isValid && entity.typeId === ENTITY_TYPE) return entity
    } catch (e) { debug(`§c[chest] could not resolve inventory entity: ${e}`) }

    const dim = cache.getCachedDimension(dimensionId)
    return dim?.getEntities({ type: ENTITY_TYPE }).find(c => c.id === entityId && c.isValid)
}

export const buildCarryItem = (blockTypeId: string, player: Player, container?: Container) => {
    const carry = new ItemStack(blockTypeId, 1)
    carry.nameTag = CONTAINER_NAMETAG
    carry.lockMode = ItemLockMode.slot

    if (!container) {
        carry.setLore([`§r§7${player.name}§r§7's Carried Container`])
        return carry
    }

    const stacks = new Map<string, { localization: string, typeId: string, nameTag?: string, amount: number }>()
    for (let i = 0; i < container.size; i++) {
        const item = container.getItem(i)
        if (!item) continue

        const known = stacks.get(item.typeId)
        if (known) known.amount += item.amount
        else stacks.set(item.typeId, { localization: item.localizationKey, typeId: item.typeId, nameTag: item.nameTag, amount: item.amount })
    }

    const entry = [...stacks.values()]
    const lore: RawText[] = entry.slice(0, MAX_DISPLAY).map(entry => {
        const loz = entry.localization
        const name = entry.nameTag ?? (loz?.endsWith('.name') ? reName(entry.typeId) : loz ?? '')
        const amount = entry.amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
        return { rawtext: [{ text: '§r§7' }, { translate: name }, { text: ' §r§7x' }, { text: amount }] }
    })

    if (lore.length === 0) lore.push({ rawtext: [{ text: `§r§7(empty container)` }] })
    if (entry.length > MAX_DISPLAY) lore.push({ rawtext: [{ text: `§r§7and ${entry.length - MAX_DISPLAY} more...` }] })

    carry.setLore(lore)
    return carry
}

const canJumpNow = (player: Player) => {
    if (PLAYER_JUMP.NO_JUMP_HOLD_CHEST && !APPLY_IMPULSE.ENABLED) return false

    let allow = false
    if (PLAYER_JUMP.ALLOW_JUMP_IN_WATER && player.isInWater) {
        allow = true
        if (APPLY_IMPULSE.ENABLED) player.applyImpulse(APPLY_IMPULSE.VECTOR)
    }

    const standingIn = player.dimension.getBlock(player.location)?.typeId
    return allow || (!!standingIn && JUMP_BLOCKS.has(standingIn))
}

export const chest_player = (player: Player) => {
    const data = carryData(player)
    if (!data) return
    if (!RUNTIME.OFFHAND_COMPATIBILITY && data.hand === EquipmentSlot.Offhand) return

    player.addEffect("slowness", SLOWNESS_DURATION, { showParticles: false, amplifier: SLOWNESS_AMPLIFIER })

    const canJump = PLAYER_JUMP.NO_JUMP_HOLD_CHEST && player.inputPermissions.isPermissionCategoryEnabled(InputPermissionCategory.Jump)
    const allowJump = isCreative(player) || canJumpNow(player)
    if (allowJump !== canJump) setJump(player, allowJump)

    const { selectedSlotIndex: slot, blockTypeId } = data
    const inv = getInv(player)?.container
    if (!inv) return

    const offhand = data.hand === EquipmentSlot.Offhand
    clsCarryItem(player, offhand ? undefined : slot, offhand)

    const item = offhand ? getHeld(player, EquipmentSlot.Offhand) : inv.getItem(slot)
    if (item?.typeId === blockTypeId && isCarryItem(item)) return

    if (item) {
        if (!alerted.has(player.id)) {
            player.sendMessage(`§7§ohotbar slot #${slot + 1} need to be empty.`)
            alerted.add(player.id)
        }
        return
    }

    // item gone, give it back
    const holding = findInv(player)
    if (!holding) {
        if (!alerted.has(player.id)) {
            player.sendMessage('§7§oSaved container is temporarily unavailable; its recovery record was retained.')
            alerted.add(player.id)
        }
        return
    }

    const token = buildCarryItem(blockTypeId, player, getInv(holding)?.container)
    if (offhand) getEqu(player).setEquipment(EquipmentSlot.Offhand, token)
    else inv.setItem(slot, token)
    alerted.delete(player.id)
}

export const chest_entityDie = ({ deadEntity }: EntityDieAfterEvent) => {
    const player = deadEntity as Player
    if (!carryData(player)) return
    if (!RUNTIME.OFFHAND_COMPATIBILITY && carryData(player)?.hand === EquipmentSlot.Offhand) return

    const { location, dimension } = player
    const container = getInv(player).container!
    const size = container?.size ?? 36
    const inv = findInv(player)
    clsChest(player)
    if (!inv) return

    try {
        inv.teleport(location, { dimension })
        recoverInventory(inv)
    } catch (e) {
        debug(`§c[chest ded] inventory retained ${inv.id}, ${e}`)
        return
    }
    setJump(player, true)

    system.runTimeout(() => {
        const drops = dimension.getEntities({
            closest: DOUBLE_CHEST_SIZE + size + 6,
            type: "minecraft:item",
            maxDistance: 3,
            location,
        })

        for (const drop of drops) {
            if (!drop.isValid) continue

            const item = drop.getComponent(EntityComponentTypes.Item)?.itemStack
            if (item?.nameTag !== CONTAINER_NAMETAG) continue

            try {
                dimension.spawnItem(new ItemStack(item.typeId, item.amount || 1), location)
                drop.remove()
            } catch { debug(`§c[chest] unexpected error while spawn normal container`) }
        }
    }, 1)
    clsCarry(player)
}
