package utils

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
)

// ChunkReader 对外暴露解密后的文件位置。只打开需要读取的分块，跳转时从对应分块
// 的加密流起点推进到块内偏移，避免为了非零 Range 读取之前的所有分块。
type ChunkReader struct {
	ctx     context.Context
	dir     string
	key     string
	chunks  []string
	offsets []int64
	pos     int64
	index   int
	file    *os.File
	reader  io.Reader
	err     error
}

func OpenChunkReader(ctx context.Context, dir, key string, chunks []string, size int64) (*ChunkReader, error) {
	reader := &ChunkReader{ctx: ctx, dir: dir, key: key, chunks: chunks, offsets: []int64{0}}
	for _, chunk := range chunks {
		if filepath.Base(chunk) != chunk {
			return nil, fmt.Errorf("invalid chunk name: %s", chunk)
		}
		info, err := os.Stat(filepath.Join(dir, chunk))
		if err != nil {
			return nil, err
		}
		reader.offsets = append(reader.offsets, reader.size()+info.Size())
	}
	if reader.size() != size {
		return nil, fmt.Errorf("cached file size changed: %d != %d", reader.size(), size)
	}
	return reader, nil
}

func (r *ChunkReader) size() int64 { return r.offsets[len(r.offsets)-1] }

func (r *ChunkReader) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekStart:
	case io.SeekCurrent:
		offset += r.pos
	case io.SeekEnd:
		offset += r.size()
	default:
		return 0, fmt.Errorf("invalid seek origin: %d", whence)
	}
	if offset < 0 {
		return 0, fmt.Errorf("negative cache seek: %d", offset)
	}
	if offset != r.pos {
		r.Close()
		r.pos = offset
	}
	return r.pos, nil
}

func (r *ChunkReader) Read(p []byte) (n int, err error) {
	defer func() {
		if err != nil && err != io.EOF {
			r.err = err
		}
	}()
	if r.pos >= r.size() {
		return 0, io.EOF
	}
	if r.file == nil || r.pos >= r.offsets[r.index+1] {
		r.Close()
		r.index = sort.Search(len(r.chunks), func(i int) bool { return r.offsets[i+1] > r.pos })
		r.file, err = os.Open(filepath.Join(r.dir, r.chunks[r.index]))
		if err != nil {
			return 0, err
		}
		r.reader, err = newCryptReader(r.key, r.index, r.file, r.ctx)
		if err != nil {
			r.Close()
			return 0, err
		}
		if _, err = io.CopyN(io.Discard, r.reader, r.pos-r.offsets[r.index]); err != nil {
			r.Close()
			return 0, err
		}
	}
	remaining := r.offsets[r.index+1] - r.pos
	n, err = r.reader.Read(p[:min(int64(len(p)), remaining)])
	r.pos += int64(n)
	if err == io.EOF && r.pos < r.offsets[r.index+1] {
		return n, io.ErrUnexpectedEOF
	}
	if err == io.EOF && r.pos < r.size() {
		// 当前块结束后，下一次 Read 将继续打开下一块。
		return n, nil
	}
	return
}

func (r *ChunkReader) Err() error { return r.err }

func (r *ChunkReader) Close() {
	if r.file != nil {
		_ = r.file.Close()
		r.file = nil
		r.reader = nil
	}
}
