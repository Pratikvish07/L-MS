import { toQR } from 'toqr';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

export function PairingQrCode({ value, size = 190 }: { value: string; size?: number }) {
  const modules = useMemo(() => toQR(value), [value]);
  const side = Math.sqrt(modules.length);
  const cell = size / side;
  return (
    <View style={[styles.frame, { width: size + 20, height: size + 20 }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {Array.from(modules, (_, index) => modules[index] ? (
          <Rect key={index} x={(index % side) * cell} y={Math.floor(index / side) * cell} width={cell + 0.2} height={cell + 0.2} fill="#111827" />
        ) : null)}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { backgroundColor: '#fff', padding: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
});
