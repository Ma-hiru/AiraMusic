precision highp float;
precision highp sampler2D;
varying highp vec2 vUv;
varying highp vec4 vBase;
varying highp vec4 vLarge;
varying highp vec4 vMedium;
varying highp vec4 vSmall;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform float uMix;
uniform float uAspect;

const vec3 LUMA = vec3(0.2125, 0.7154, 0.0721);

vec2 rotate(vec2 direction, vec2 p) {
    return mat2(direction.x, -direction.y, direction.y, direction.x) * p;
}

vec2 spriteUv(vec2 p, vec4 sprite) {
    return rotate(sprite.zw, p - sprite.xy) + 0.5;
}

vec3 cover(vec2 uv) {
    vec3 color = texture2D(uTexA, uv).rgb;
    if (uMix > 0.001) color = mix(color, texture2D(uTexB, uv).rgb, uMix);
    return color;
}

vec3 overlay(vec3 underneath, vec2 uv) {
    float radius = length(uv - 0.5);
    if (radius >= 0.5) return underneath;

    // Feather the sampled colors. Interpolating UVs would drag unrelated
    // cover details across the seam as the sprites rotate.
    float weight = 1.0 - smoothstep(0.05, 0.5, radius);
    vec3 top = cover(uv);
    vec3 color = mix(underneath, top, weight);

    // Only restore chroma lost to cancellation. Keep the blended luminance,
    // and let the correction fade for neutral or exactly opposite hues.
    vec3 a = underneath - dot(underneath, LUMA);
    vec3 b = top - dot(top, LUMA);
    float ca = length(a);
    float cb = length(b);
    float loss = max(0.0, mix(ca, cb, weight) - length(mix(a, b, weight)));
    vec3 tint = a / (ca + 0.012) + b / (cb + 0.012);
    return color + tint * (min(0.09, 1.55 * loss) / (length(tint) + 0.23));
}

void main() {
    vec2 d = (vUv - 0.5) * vec2(1.0, 1.0 / uAspect);
    float falloff = max(0.0, 1.0 - length(d) / 0.8);
    float angle = -3.25 * falloff * falloff;
    vec2 p = rotate(vec2(cos(angle), sin(angle)), d);

    // Keep some of the broadest layer visible through the smaller swirls.
    vec3 base = cover(spriteUv(p, vBase));
    vec3 color = overlay(base, spriteUv(p, vLarge));
    color = overlay(color, spriteUv(p, vMedium));
    color = overlay(color, spriteUv(p, vSmall));
    color = mix(color, base, 0.2);

    // Soften strong color peaks before the blur and final saturation boost.
    vec3 chroma = color - dot(color, LUMA);
    color -= chroma * (0.18 * smoothstep(0.045, 0.21, length(chroma)));
    gl_FragColor = vec4(color, 1.0);
}
