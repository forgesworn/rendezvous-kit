import { bounds, children } from './core.js';
/** Traverse in base32 order, compacting each subtree before testing the result budget. */
export function subdivide(classify, min, max, budget, siblings) {
    for (let depth = max; depth >= min; depth--) {
        const result = [];
        // A pending exact merge can still replace up to 32 children per open level.
        // A complete interior subtree always compacts to one cell, even at threshold 1.
        const visit = (hash, inside = false) => {
            const state = inside ? 'inside' : classify(bounds(hash));
            if (state === 'outside')
                return true;
            if (hash.length === depth || (state === 'inside' && hash.length >= min)) {
                result.push(hash);
                return true;
            }
            const start = result.length;
            let complete = 0;
            for (const child of children(hash)) {
                const before = result.length;
                if (!visit(child, state === 'inside'))
                    return false;
                if (result.length === before + 1 && result[before] === child)
                    complete++;
                if (result.length > budget + 32 * (depth - min))
                    return false;
            }
            if (hash.length >= min && complete >= siblings) {
                result.length = start;
                result.push(hash);
            }
            return result.length - start <= budget || (siblings < 32 && hash.length > min);
        };
        if (children('').every((h) => visit(h) && result.length <= budget))
            return result;
    }
    throw new RangeError(`Cannot cover the region at precision ${min}. Increase maxCells above ${budget} or reduce minPrecision.`);
}
