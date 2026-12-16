
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { InterfaceType } from './InterfaceType';

export class InlineInterfaceType extends InterfaceType {
    public constructor(
    ) {
        super('');
    }

    public readonly isInline = true;

    public toString() {
        const ownSymbols = this.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime);

        // eslint-disable-next-line no-bitwise
        const entries = ownSymbols.map(s => `${s.flags & SymbolTypeFlag.optional ? 'optional ' : ''}${s.name} as ${s.type.toString()}`);
        if (this.indexSignature) {
            const { keyName, keyType, valueType } = this.indexSignature;
            entries.unshift(`[${keyName ?? 'key'} as ${keyType.toString()}] as ${valueType.toString()}`);
        }
        return `{${entries.join(', ')}}`;
    }
}
