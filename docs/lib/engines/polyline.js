/** Decode a polyline encoded with precision 5 or 6 into [lon, lat] pairs. */
export function decodePolyline(encoded, scale, limit = Infinity) {
    if (typeof encoded !== 'string' || !encoded)
        throw new Error('Missing route shape');
    const coordinates = [];
    let index = 0;
    let lat = 0;
    let lon = 0;
    function delta() {
        let value = 0;
        // A longitude change of 360 degrees fits in six five-bit groups.
        for (let shift = 0; shift < 30 && index < encoded.length; shift += 5) {
            const byte = encoded.charCodeAt(index++) - 63;
            if (byte < 0 || byte > 63)
                break;
            value |= (byte & 31) << shift;
            if (byte < 32)
                return (value & 1) ? ~(value >> 1) : (value >> 1);
        }
        throw new Error('Invalid route shape');
    }
    while (index < encoded.length) {
        lat += delta();
        lon += delta();
        if (Math.abs(lat) > 90 * scale || Math.abs(lon) > 180 * scale)
            throw new Error('Invalid coordinate');
        if (coordinates.length >= limit)
            throw new Error('Too many route points');
        coordinates.push([lon / scale, lat / scale]);
    }
    if (coordinates.length < 2)
        throw new Error('Incomplete route shape');
    return coordinates;
}
