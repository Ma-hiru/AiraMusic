precision highp float;
precision highp sampler2D;
varying highp vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;

void main() {
    // LINEAR at the midpoint already averages adjacent texels on even axes.
    if (uStep.x == 0.0 && uStep.y == 0.0) {
        gl_FragColor = texture2D(uTex, vUv);
    } else {
        vec4 pair = texture2D(uTex, vUv - uStep) + texture2D(uTex, vUv + uStep);
        if (uStep.x == 0.0 || uStep.y == 0.0) {
            gl_FragColor = pair * 0.5;
        } else {
            vec2 other = vec2(uStep.x, -uStep.y);
            gl_FragColor = (pair + texture2D(uTex, vUv - other) + texture2D(uTex, vUv + other)) * 0.25;
        }
    }
}
