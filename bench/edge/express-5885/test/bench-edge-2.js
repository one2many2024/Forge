// bench edge case: wildcard segments are decoded individually, so an encoded slash stays inside one segment
'use strict'

var express = require('../')
  , request = require('supertest');

describe('app.router', function(){
  describe('*name', function(){
    it('should decode each captured segment', function(done){
      var app = express();

      app.get('/files/*file', function(req, res){
        res.json(req.params.file);
      });

      request(app)
      .get('/files/a%20b/c%2Fd.txt')
      .expect(200, ['a b', 'c/d.txt'], done)
    })
  })
})
