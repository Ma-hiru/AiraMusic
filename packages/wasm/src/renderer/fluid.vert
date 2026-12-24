attribute vec2 aPos;
varying highp vec2 vUv;

// Only the scene program consumes these varyings. The four rigid transforms
// are constant over the full-screen triangle, even though the warp is not.
uniform float uTime;
uniform float uAspect;
varying highp vec4 vBase;
varying highp vec4 vLarge;
varying highp vec4 vMedium;
varying highp vec4 vSmall;

vec2 direction(float angle) {
    return vec2(cos(angle), sin(angle));
}

vec4 sprite(vec2 center, float scale, float angle) {
    return vec4(center, direction(angle) / scale);
}

void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);

    vec2 offset = vec2(0.1, 0.1 / uAspect);
    vBase = sprite(vec2(0.0), max(1.25, 1.25 / uAspect), uTime * 0.09);
    vLarge = sprite(-offset, 0.8, -uTime * 0.24);
    vMedium = sprite(0.25 * direction(-uTime * 0.135 + 1.0), 0.5, uTime * 0.18);
    vSmall = sprite(offset + 0.25 * direction(uTime * 0.09 + 3.0), 0.25, -uTime * 0.12);
}
