const CHUNK_SIZE = 1024;

class ChirpDropMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(CHUNK_SIZE);
    this._offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;

    let readIndex = 0;
    while (readIndex < channel.length) {
      const space = CHUNK_SIZE - this._offset;
      const toCopy = Math.min(space, channel.length - readIndex);
      this._buffer.set(channel.subarray(readIndex, readIndex + toCopy), this._offset);
      this._offset += toCopy;
      readIndex += toCopy;

      if (this._offset === CHUNK_SIZE) {
        const chunk = this._buffer;
        this.port.postMessage(chunk, [chunk.buffer]);
        this._buffer = new Float32Array(CHUNK_SIZE);
        this._offset = 0;
      }
    }

    return true;
  }
}

registerProcessor('chirpdrop-mic-processor', ChirpDropMicProcessor);
