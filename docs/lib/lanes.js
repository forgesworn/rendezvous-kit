const directions = new Set([
    'sharp left',
    'left',
    'slight left',
    'straight',
    'slight right',
    'right',
    'sharp right',
    'uturn',
]);
function validLanes(lanes) {
    return (Array.isArray(lanes) &&
        lanes.length >= 2 &&
        lanes.length <= 12 &&
        lanes.every((lane) => {
            if (!lane || typeof lane.active !== 'boolean')
                return false;
            const arrows = lane.directions;
            return (Array.isArray(arrows) &&
                arrows.length <= directions.size &&
                arrows.every((arrow) => directions.has(arrow)) &&
                new Set(arrows).size === arrows.length &&
                (lane.selected === undefined ? !lane.active : arrows.includes(lane.selected)));
        }) &&
        lanes.some((lane) => lane.active));
}
/** Validate a complete set of saved lane diagrams against the path length. */
export function isLaneGuidance(value, points) {
    return (Number.isSafeInteger(points) &&
        points > 2 &&
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= 2048 &&
        value.every((row, i) => Number.isInteger(row?.index) &&
            row.index > (i ? value[i - 1].index : 0) &&
            row.index < points - 1 &&
            validLanes(row.lanes)));
}
/** Read the optional Valhalla gateway extension. The gateway checks complete
 * shapes. Verify each location on the decoded polyline again before display. */
export function decodeLanes(raw, coordinates) {
    if (!Array.isArray(raw) || !raw.length || raw.length > 2048)
        return;
    const result = [];
    let previous = 0;
    for (const row of raw) {
        const index = row?.geometry_index;
        if (!Number.isInteger(index) || index <= previous || index >= coordinates.length - 1)
            return;
        previous = index;
        const [lon, lat] = coordinates[index];
        if (!Array.isArray(row.location) ||
            row.location.length !== 2 ||
            row.location[0] !== lon ||
            row.location[1] !== lat)
            continue;
        if (!Array.isArray(row.lanes) || row.lanes.length < 2 || row.lanes.length > 12)
            continue;
        const lanes = [];
        for (const lane of row.lanes) {
            if (typeof lane?.valid !== 'boolean' ||
                (lane.active && !lane.valid) ||
                lane.valid !== (lane.valid_indication !== undefined))
                break;
            lanes.push({
                directions: lane.indications,
                active: lane.active,
                ...(lane.valid ? { selected: lane.valid_indication } : {}),
            });
        }
        // Dropping even one lane would shift all subsequent lane numbers.
        if (lanes.length === row.lanes.length && validLanes(lanes))
            result.push({ index, lanes });
    }
    if (result.length)
        return result;
}
